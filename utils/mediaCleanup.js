// utils/mediaCleanup.js
// メッセージを取り消した時に、そのメッセージだけが使っていた画像・動画・ファイルを置き場所から消す。
// 以前は /api/media/delete が Cloudinary の管理API(Basic認証が要る)に署名付きの本文を送っていて
// 一度も成功しておらず、取り消したメッセージのファイルは誰でも開けるURLのまま残り続けていた。
const crypto = require('crypto');
const db = require('../db/db');

// テストの時だけ、偽の Cloudinary に向けられる(本番では環境変数を書いても読まない)
function apiBase() {
  if (process.env.NODE_ENV === 'test' && process.env.CLOUDINARY_API_BASE) return process.env.CLOUDINARY_API_BASE.replace(/\/$/, '');
  return 'https://api.cloudinary.com';
}

function sign(params) {
  const sorted = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  return crypto.createHash('sha256').update(sorted + process.env.CLOUDINARY_API_SECRET).digest('hex');
}

// Cloudinary のアップロードAPI(/<種類>/destroy)で消す。種類が分からないので raw → image → video の順に試す。
// 消せたら true、どこにも無かったら false。通信や設定の失敗は例外
async function destroyCloudinary(publicId) {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME, key = process.env.CLOUDINARY_API_KEY, secret = process.env.CLOUDINARY_API_SECRET;
  if (!cloud || !key || !secret) throw new Error('cloudinary not configured');
  for (const type of ['raw', 'image', 'video']) {
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { invalidate: 'true', public_id: publicId, timestamp };
    const body = new URLSearchParams({ ...params, api_key: key, signature: sign(params), signature_algorithm: 'sha256' });
    const r = await fetch(`${apiBase()}/v1_1/${cloud}/${type}/destroy`, { method: 'POST', body, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error('cloudinary destroy ' + r.status);
    const j = await r.json().catch(() => ({}));
    if (j.result === 'ok') return true;
  }
  return false;
}

// 本文(JSON)からファイルの publicId を取り出す。暗号化されていて読めない本文からは何も取れない
function publicIdsOf(content) {
  if (typeof content !== 'string' || content[0] !== '{') return [];
  let o; try { o = JSON.parse(content); } catch (_) { return []; }
  const ids = [];
  if (o && typeof o.mediaPublicId === 'string') ids.push(o.mediaPublicId);
  return ids.filter(id => id && id.length <= 300 && /^[A-Za-z0-9_./-]+$/.test(id) && !id.includes('..'));
}

// まだ消していない別のメッセージがその publicId を使っていれば消さない(転送などで同じファイルを指していることがある)
async function stillUsed(publicId) {
  const pat = `%"mediaPublicId":"${publicId.replace(/[!%_]/g, c => '!' + c)}"%`;
  const a = await db.get("SELECT 1 AS x FROM messages WHERE deleted_at IS NULL AND content LIKE ? ESCAPE '!' LIMIT 1", [pat]);
  if (a) return true;
  const b = await db.get("SELECT 1 AS x FROM group_messages WHERE deleted_at IS NULL AND content LIKE ? ESCAPE '!' LIMIT 1", [pat]);
  return !!b;
}

// 置き場所が、そのメッセージの会話のものかを確かめる。本文は送った人が自由に書けるので、
// 他の会話のファイルの publicId を書いて送ってから取り消すと、それを消せてしまう
function inScope(publicId, scope) {
  if (publicId.startsWith('gd_')) return true; // ドライブは removeOwned が持ち主を確かめる
  if (scope.dm) {
    const m = /^brochat\/dm\/([^/]+)\//.exec(publicId);
    if (!m) return false;
    const ids = m[1].split('_');
    return ids.includes(scope.dm[0]) && ids.includes(scope.dm[1]);
  }
  if (scope.groupId) return publicId.startsWith(`brochat/groups/${scope.groupId}/`);
  return false;
}

// 取り消したメッセージの本文を渡す。失敗しても取り消し自体は済んでいるので、記録だけ残して終わる
async function cleanupDeletedMessage(senderId, content, scope) {
  for (const id of publicIdsOf(content)) {
    try {
      if (!inScope(id, scope)) continue;
      if (await stillUsed(id)) continue;
      if (id.startsWith('gd_')) await require('../routes/drive').removeOwned(senderId, id);
      else await destroyCloudinary(id);
    } catch (e) {
      console.error('[mediaCleanup] failed:', e.message);
    }
  }
}

// 自分のクラウドの配信URL(https://res.cloudinary.com/<cloud>/<種類>/upload/v123/<publicId>.<拡張子>)から publicId を取る
function publicIdFromUrl(url) {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  if (!cloud || typeof url !== 'string') return null;
  const m = /^https:\/\/res\.cloudinary\.com\/([^/]+)\/(?:image|video|raw)\/upload\/(?:v\d+\/)?([A-Za-z0-9_./-]+?)(?:\.[A-Za-z0-9]{1,8})?$/.exec(url);
  if (!m || m[1] !== cloud || m[2].includes('..')) return null;
  return m[2];
}

// 投稿者が自分の投稿を消した時、その人の投稿フォルダ(brochat/posts/<本人>/)の画像・動画を消す
async function cleanupDeletedPost(authorId, mediaUrl) {
  const id = publicIdFromUrl(mediaUrl);
  if (!id || !id.startsWith(`brochat/posts/${authorId}/`)) return;
  try {
    const other = await db.get('SELECT 1 AS x FROM posts WHERE deleted_at IS NULL AND media_url = ? LIMIT 1', [mediaUrl]);
    if (!other) await destroyCloudinary(id);
  } catch (e) { console.error('[mediaCleanup] post media failed:', e.message); }
}

module.exports = { destroyCloudinary, publicIdsOf, publicIdFromUrl, cleanupDeletedMessage, cleanupDeletedPost };
