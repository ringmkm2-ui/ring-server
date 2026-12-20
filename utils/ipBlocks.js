// utils/ipBlocks.js
// 管理者が止めた接続元(IP、またはIPの範囲)。ここに当たる所からは API も WebSocket も使えない。
// 管理画面のAPIだけは対象外(間違えて自分のIPを止めても、解除できるように)。
//
// 判定はリクエストごとに走るので、DBの内容はメモリに持っておき、追加・削除の時と30秒ごとに読み直す。
const net = require('net');
const db = require('../db/db');
const { isInternal } = require('./clientIp');

const REFRESH_MS = 30 * 1000;
// 広すぎる範囲は止めない(学校や携帯会社の利用者をまとめて締め出さないように)
const MIN_PREFIX = { 4: 16, 6: 32 };

let list = new net.BlockList();
let rows = [];
let loadedAt = 0;
let loading = null;

function norm(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7);
  return s;
}

// 入力("1.2.3.4" / "1.2.3.0/24" / IPv6)を、保存する形("1.2.3.4/32" など)にする。だめなら { error }
function parse(input) {
  const raw = String(input || '').trim();
  const [addrRaw, prefRaw, extra] = raw.split('/');
  if (extra !== undefined) return { error: 'IPアドレスの形が正しくありません' };
  const addr = norm(addrRaw);
  const fam = net.isIP(addr);
  if (!fam) return { error: 'IPアドレスの形が正しくありません' };
  const max = fam === 4 ? 32 : 128;
  let prefix = max;
  if (prefRaw !== undefined) {
    if (!/^\d{1,3}$/.test(prefRaw)) return { error: '範囲(/の後ろ)の形が正しくありません' };
    prefix = Number(prefRaw);
    if (prefix > max) return { error: '範囲(/の後ろ)の形が正しくありません' };
  }
  if (prefix < MIN_PREFIX[fam]) return { error: `範囲が広すぎます(IPv${fam}は/${MIN_PREFIX[fam]}より狭くしてください)` };
  // Render の中の通り道や自分自身を止めると、全員が使えなくなる
  if (isInternal(addr)) return { error: '内部のアドレス(10.x など)は止められません。全員が使えなくなります' };
  return { cidr: `${addr}/${prefix}`, family: fam, addr, prefix };
}

function build(newRows) {
  const bl = new net.BlockList();
  for (const r of newRows) {
    const p = parse(r.cidr);
    if (p.error) continue;
    try { bl.addSubnet(p.addr, p.prefix, p.family === 4 ? 'ipv4' : 'ipv6'); } catch (e) { /* 壊れた行は無視 */ }
  }
  list = bl;
  rows = newRows;
  loadedAt = Date.now();
}

async function reload() {
  if (loading) return loading;
  loading = (async () => {
    try {
      build(await db.all('SELECT cidr, reason, user_id, created_ms FROM ip_blocks ORDER BY created_ms DESC'));
    } catch (e) {
      // 読めない時は前の一覧のまま(止めた人が、DBの不調で戻ってこないように)
      console.error('[ipBlocks] reload failed:', e.message);
      loadedAt = Date.now();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

function isBlocked(ip) {
  if (Date.now() - loadedAt > REFRESH_MS) reload().catch(() => {});
  const s = norm(ip);
  const fam = net.isIP(s);
  if (!fam || !rows.length) return false;
  try { return list.check(s, fam === 4 ? 'ipv4' : 'ipv6'); } catch (e) { return false; }
}

async function add(input, { reason, userId } = {}) {
  const p = parse(input);
  if (p.error) return p;
  await db.run(
    `INSERT INTO ip_blocks (cidr, reason, user_id, created_ms) VALUES (?, ?, ?, ?)
     ON CONFLICT(cidr) DO UPDATE SET reason = excluded.reason, user_id = excluded.user_id`,
    [p.cidr, reason ? String(reason).slice(0, 200) : null, userId ? String(userId).slice(0, 100) : null, Date.now()]
  );
  loadedAt = 0;
  await reload();
  return { cidr: p.cidr };
}

async function remove(input) {
  const p = parse(input);
  const cidr = p.error ? String(input || '').trim().slice(0, 100) : p.cidr;
  const r = await db.run('DELETE FROM ip_blocks WHERE cidr = ?', [cidr]);
  loadedAt = 0;
  await reload();
  return { removed: !!(r && r.changes), cidr };
}

async function all() {
  await reload();
  return rows.map(r => ({ cidr: r.cidr, reason: r.reason || null, userId: r.user_id || null, createdAt: Number(r.created_ms) || null }));
}

const BLOCKED = { error: 'この接続元からは利用できません', ipBlocked: true };

// Express用。/api/admin 以外の /api を止める
function middleware(req, res, next) {
  const p = req.path || '';
  if (!p.startsWith('/api/') || p.startsWith('/api/admin/') || p === '/api/admin') return next();
  if (!isBlocked(req.ip)) return next();
  try { require('./auditLog').mark({ result: 'ip_blocked' }); } catch (e) {}
  return res.status(403).json(BLOCKED);
}

module.exports = { parse, isBlocked, add, remove, all, reload, middleware, BLOCKED };
