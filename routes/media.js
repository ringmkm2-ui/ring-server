// routes/media.js
// 送信済みメディア(Cloudinary)の削除だけを担当する。
//
// 以前あった分割アップロード(init/chunk/complete/download)とサーバーディスクへの
// 保存(storage/)は、画面がBase64インライン方式に移行した時点で誰からも呼ばれなく
// なっていた。生かしておくと「ログインした誰でもサーバーのディスクを埋められる」
// 入口が残るだけなので、コードごと削除した。
// 将来また分割アップロードを使うなら、1ユーザーあたりの容量上限とチャンク番号の
// 範囲チェックを入れたうえで作り直すこと。
const express = require('express');
const db = require('../db/db');
const { verifyToken } = require('../utils/authMiddleware');
const { asyncHandler } = require('../utils/asyncHandler');
const { mediaUploadLimiter } = require('../utils/rateLimits');

const router = express.Router();

// 鍵はRenderの環境変数から読む(以前はソースコードにハードコードされており、
// GitHubリポジトリを閲覧できる人間には全て筒抜けだった重大な機密情報漏洩だった)。
const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME;
const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

function generateCloudinarySig(params) {
  const crypto = require('crypto');
  const sorted = Object.keys(params)
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHash('sha256').update(sorted + CLOUDINARY_API_SECRET).digest('hex');
}

// --- Cloudinary へのアップロード許可(署名) ---
// 以前は端末から「署名なしプリセット(brochat_upload)」で直接アップロードしていた。プリセット名とクラウド名が
// 公開ソースに載っているので、ログインしていない世界中の誰でも好きなフォルダに好きなファイルを置けた
// (容量を使い切って全員の画像を止める・こちらのアカウントでマルウェアを配る、が可能)。
// 今は、置き場所がその人の会話・グループ・投稿かを確かめてから、サーバーが1件ずつ署名を出す。
// Cloudinaryの管理画面で brochat_upload を無効(Signed)にすれば、署名の無いアップロードは通らなくなる。
const { canUploadTo } = require('../utils/uploadScope');
const { consume } = require('../utils/attemptLimit');
const { isGuestUser } = require('../utils/guest');
// 1人が1日にもらえる署名の数。Cloudinaryへは端末から直接送るので、サーバーは容量を見られず、回数で絞るしかない。
// ふつうの人は写真1枚に1回使うので広く。ゲストは使い捨てで何人でも作れるので、投稿と報告の添付は少しだけ。
const SIGN_DAY_MS = 24 * 3600 * 1000;
const SIGN_LIMITS = { member: { all: 1000, reports: 30 }, guest: { all: 200, posts: 5, reports: 3 } };
const signKind = folder => (folder === 'brochat/reports' ? 'reports' : /^brochat\/posts(\/|$)/.test(folder) ? 'posts' : null);
const signLimiter = require('express-rate-limit')({
  windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
  ...require('../utils/rateLimits').perUser,
  message: { error: 'アップロードが多すぎます。しばらくしてからお試しください。' },
});
router.post('/sign', signLimiter, verifyToken, asyncHandler(async (req, res) => {
  const folder = req.body && req.body.folder;
  // 署名そのものはログに出さない(知っていればアップロードできてしまう)。どの置き場所向けかだけ残す
  require('../utils/auditLog').mark({ action: 'media.sign', target: typeof folder === 'string' ? 'folder:' + folder : '' });
  if (!CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) return res.status(503).json({ error: 'not configured' });
  if (!(await canUploadTo(req.user.userId, folder))) return res.status(403).json({ error: 'この場所には置けません' });
  const uid = req.user.userId;
  const lim = SIGN_LIMITS[(await isGuestUser(uid)) ? 'guest' : 'member'];
  const kind = signKind(folder);
  const OVER = { error: '今日アップロードできる量を超えました。明日またお試しください' };
  if (kind && lim[kind] && !(await consume(`sign:${kind}:${uid}`, lim[kind], SIGN_DAY_MS))) return res.status(429).json(OVER);
  if (!(await consume(`sign:all:${uid}`, lim.all, SIGN_DAY_MS))) return res.status(429).json(OVER);
  const timestamp = Math.floor(Date.now() / 1000);
  // allowed_formats は署名に入れない。Cloudinaryは送られた項目すべてで署名を確かめるので、ここで足すと
  // 端末側(public/js/cloudinarySign.js)が同じ値を送るまで全部のアップロードが 401 になる。
  // しかもトークの添付は暗号文を raw で置いており、形式で絞る対象にならない。
  // 署名にはファイル名(public_id)もサーバーが決めて入れる。以前は「置き場所+時刻」だけに署名していたため、
  // 1回もらった署名を1時間使い回して何千個でもアップロードでき(Cloudinaryは同じ署名の再利用を止めない)、
  // 1日の回数制限が意味をなさなかった。今は1つの署名で置けるのは1ファイルだけ(同じ名前に上書きになる)。
  const publicId = require('crypto').randomBytes(12).toString('hex');
  const signature = generateCloudinarySig({ folder, public_id: publicId, timestamp });
  res.json({ cloudName: CLOUDINARY_CLOUD_NAME || 'a6rxinoz', apiKey: CLOUDINARY_API_KEY, timestamp, folder, publicId, signature, signatureAlgorithm: 'sha256' });
}));

// --- Cloudinary からメディアを削除 ---
router.post('/delete', verifyToken, mediaUploadLimiter, asyncHandler(async (req, res) => {
  const { publicId } = req.body || {};

  if (!publicId || typeof publicId !== 'string' || publicId.length > 300) {
    return res.status(400).json({ error: 'publicId is required' });
  }
  // Googleドライブに置いたもの(gd_<id>)は、置いた本人だけが消せる
  if (publicId.startsWith('gd_')) {
    try {
      const ok = await require('./drive').removeOwned(req.user.userId, publicId);
      return ok ? res.json({ ok: true }) : res.status(403).json({ error: 'このメディアを削除する権限がありません' });
    } catch (e) {
      return res.status(502).json({ error: '削除に失敗しました' });
    }
  }
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    return res.status(500).json({ error: 'Cloudinary設定がサーバーに未設定です' });
  }

  // 置き場所でも確かめる: 自分が当事者のDM(brochat/dm/<自分>_<相手>/...)か、
  // 自分がメンバーのグループ(brochat/groups/<グループ>/...)のファイルだけ。
  // mediaPublicId は送る側が自由に書けるので、下のメッセージ照合だけでは他人のファイルを指定できた
  {
    const dm = /^brochat\/dm\/([^/]+)\//.exec(publicId);
    const gr = /^brochat\/groups\/([^/]+)\//.exec(publicId);
    let okScope = false;
    if (dm) okScope = dm[1].split('_').includes(req.user.userId);
    else if (gr) okScope = !!(await db.get('SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?', [gr[1], req.user.userId]));
    if (!okScope) return res.status(403).json({ error: 'このメディアを削除する権限がありません' });
  }

  // 認可チェック: publicIdは自分が送信者(sender_id)であるメッセージのcontentに
  // 含まれている場合のみ削除を許可する(DM・グループメッセージの両方をチェック)。
  // これが無いと、publicIdを知るだけで他人の画像/動画を消せてしまう(IDOR)。
  // LIKEのエスケープ文字は '!' にする。バックスラッシュだと、SQLiteとPostgreSQLで
  // 文字列リテラルの扱いが違い、どちらかで「ESCAPEは1文字」エラーになる。
  const escapedId = publicId.replace(/[!%_]/g, c => '!' + c);
  const likePattern = `%"mediaPublicId":"${escapedId}"%`;
  const ownDm = await db.get(
    "SELECT id FROM messages WHERE sender_id = ? AND content LIKE ? ESCAPE '!'",
    [req.user.userId, likePattern]
  );
  const ownGroupMsg = ownDm ? null : await db.get(
    "SELECT id FROM group_messages WHERE sender_id = ? AND content LIKE ? ESCAPE '!'",
    [req.user.userId, likePattern]
  );
  if (!ownDm && !ownGroupMsg) {
    return res.status(403).json({ error: 'このメディアを削除する権限がありません' });
  }
  // 相手のメッセージに入っている publicId を自分のメッセージにも書いて送れば、上の照合は通ってしまい、
  // 相手の画像・動画を消せた。他の人のメッセージにも同じ publicId があれば消させない
  const othersDm = await db.get(
    "SELECT id FROM messages WHERE sender_id <> ? AND content LIKE ? ESCAPE '!'",
    [req.user.userId, likePattern]
  );
  const othersGroup = othersDm ? null : await db.get(
    "SELECT id FROM group_messages WHERE sender_id <> ? AND content LIKE ? ESCAPE '!'",
    [req.user.userId, likePattern]
  );
  if (othersDm || othersGroup) {
    return res.status(403).json({ error: 'このメディアを削除する権限がありません' });
  }

  try {
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { public_id: publicId, api_key: CLOUDINARY_API_KEY, timestamp };
    params.signature = generateCloudinarySig(params);

    const formData = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => formData.append(key, value));

    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/resources/image/upload`,
      { method: 'DELETE', body: formData, signal: AbortSignal.timeout(12000) }
    );

    if (!response.ok) {
      console.error('[cloudinary] Delete failed:', response.status);
      return res.status(502).json({ error: 'Delete failed' });
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('[cloudinary] Delete error:', e.message);
    res.status(502).json({ error: 'Delete failed' });
  }
}));

module.exports = router;
