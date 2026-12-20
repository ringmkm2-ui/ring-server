// routes/admin.js
// -----------------------------------------------------------------------
// 管理者専用API(管理用exeから使う)。
// 環境変数 ADMIN_API_KEY が未設定ならこのAPI全体が存在しない扱い(404)になる。
// 鍵はヘッダー x-admin-key で渡す。通常ユーザーのJWTとは完全に別物。
// -----------------------------------------------------------------------
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db/db');
const { asyncHandler } = require('../utils/asyncHandler');
const { validatePassword } = require('../utils/passwordPolicy');
const sessionEvents = require('../utils/sessionEvents');
const pkg = require('../package.json');
const { v4: uuidv4 } = require('uuid');

const router = express.Router();

// 鍵の総当たり対策: 鍵が違う(401)だけ数えて、IP単位で15分に10回まで
// (入力ミスの400や対象なしの404まで数えると、管理画面の普通の操作で締め出される)
const failLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode !== 401,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '試行が多すぎます。しばらくしてから再度お試しください。' },
});

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest(); }

function requireAdmin(req, res, next) {
  const key = process.env.ADMIN_API_KEY;
  if (!key || key.length < 16) return res.status(404).json({ error: 'Not Found' });
  const given = req.get('x-admin-key') || '';
  if (!crypto.timingSafeEqual(sha(given), sha(key))) return res.status(401).json({ error: '管理キーが違います' });
  // 管理キーはユーザーではないので、操作ログでは user=admin とする(キーそのものは出さない)
  require('../utils/auditLog').setUser('admin');
  next();
}

router.use(failLimiter, requireAdmin);

async function count(sql, params = []) {
  try { const r = await db.get(sql, params); return Number(r && r.n) || 0; } catch (e) { return null; }
}

// 操作ログ。失敗しても本処理は落とさない。パスワードや鍵は渡さないこと
async function audit(req, action, target, detail) {
  // Renderのログにも同じ操作を残す(DBの admin_audit が見られない時でも追えるように)。detailは中身を出さない
  const tt = target || {};
  require('../utils/auditLog').mark({ action: 'admin.' + action, target: tt.id ? `${tt.type || 'id'}:${tt.id}` : '' });
  try {
    const t = target || {};
    await db.run(
      'INSERT INTO admin_audit (id, action, target_type, target_id, target_label, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [uuidv4(), action, t.type || null, t.id ? String(t.id).slice(0, 100) : null, t.label ? String(t.label).slice(0, 100) : null, detail ? String(detail).slice(0, 500) : null, String(req.ip || '').slice(0, 64)]
    );
  } catch (e) { console.error('[admin] audit failed:', e.message); }
}

function intParam(v, min, max, def) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function likeOf(q) { return `%${q.replace(/[%_\\]/g, m => '\\' + m)}%`; }
// created_at と比べる用(SQLiteの文字列でもPostgresのTIMESTAMPでも通る形)
function sqlTime(ms) { return new Date(ms).toISOString().replace('T', ' ').slice(0, 19); }
function getOnlineFn() {
  try { return require('../ws/wsServer').isUserOnline; } catch (e) { return () => false; }
}

router.get('/stats', asyncHandler(async (req, res) => {
  let online = null;
  try {
    const { isUserOnline } = require('../ws/wsServer');
    const ids = await db.all("SELECT id FROM users WHERE password_hash <> ''");
    online = ids.filter(u => isUserOnline(u.id)).length;
  } catch (e) {}
  let wsConnections = null;
  try { wsConnections = require('../ws/wsServer').onlineUsers().reduce((a, u) => a + (u.devices || 0), 0); } catch (e) {}
  let dbMs = null;
  try { const t0 = process.hrtime.bigint(); await db.get('SELECT 1 AS n'); dbMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10; } catch (e) {}
  const now = Date.now();
  res.json({
    version: pkg.version,
    adminApi: 4, // 4: 新規アカウントの承認(承認待ちの一覧・承認・拒否)
    uptimeSec: Math.floor(process.uptime()),
    memoryMB: Math.round(process.memoryUsage().rss / 1048576),
    users: await count("SELECT COUNT(*) AS n FROM users WHERE password_hash <> ''"),
    online,
    messages: await count('SELECT COUNT(*) AS n FROM messages'),
    groupMessages: await count('SELECT COUNT(*) AS n FROM group_messages'),
    groups: await count('SELECT COUNT(*) AS n FROM groups'),
    posts: await count('SELECT COUNT(*) AS n FROM posts'),
    activeSessions: await count('SELECT COUNT(*) AS n FROM user_sessions WHERE revoked_at IS NULL'),
    newUsers24h: await count("SELECT COUNT(*) AS n FROM users WHERE substr(username, 1, 8) != 'deleted_' AND created_at >= ?", [sqlTime(now - 24 * 3600 * 1000)]),
    newUsers7d: await count("SELECT COUNT(*) AS n FROM users WHERE substr(username, 1, 8) != 'deleted_' AND created_at >= ?", [sqlTime(now - 7 * 24 * 3600 * 1000)]),
    openReports: await count("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'"),
    bannedUsers: await count("SELECT COUNT(*) AS n FROM users WHERE substr(username, 1, 8) != 'deleted_' AND banned_until > ?", [now]),
    pendingUsers: await count("SELECT COUNT(*) AS n FROM users WHERE substr(username, 1, 8) != 'deleted_' AND approval = 'pending'"),
    dbMs,
    wsConnections,
  });
}));

// ---- ユーザー ----
const USER_COLS = `u.id, u.user_id, u.username, u.display_name, u.real_name, u.bio, u.profile_pic, u.created_at,
       u.banned_until, u.ban_reason, u.email_verified_at, u.totp_enabled, u.password_hash, u.approval, u.signup_ip,
       (SELECT MAX(s.last_seen_at) FROM user_sessions s WHERE s.user_id = u.id) AS last_seen`;

// username -> 失敗回数。IN の個数が増えすぎないよう分けて引く
async function failsFor(usernames) {
  const { LOGIN_POLICY, accountFailCount } = require('../utils/attemptLimit');
  const out = new Map();
  for (let i = 0; i < usernames.length; i += 500) {
    const m = await accountFailCount(LOGIN_POLICY, usernames.slice(i, i + 500));
    for (const [k, v] of m) out.set(k, v);
  }
  return out;
}

function toUser(u, fails, isOnline) {
  const { LOGIN_POLICY } = require('../utils/attemptLimit');
  const bu = Number(u.banned_until || 0);
  const banned = bu > Date.now();
  const f = fails.get(u.username) || 0;
  return {
    id: u.id,
    userId: u.user_id,
    username: u.username,
    displayName: u.display_name,
    realName: u.real_name || '',
    createdAt: u.created_at,
    lastSeen: u.last_seen || null,
    locked: f >= LOGIN_POLICY.perAccount,
    failedLogins: f,
    banned,
    bannedUntil: banned ? bu : null,
    banReason: u.ban_reason || null,
    online: !!isOnline(u.id),
    emailVerified: !!u.email_verified_at,
    googleOnly: !u.password_hash,
    totp: !!u.totp_enabled,
    approval: u.approval || null, // null=承認済み / 'pending'=承認待ち / 'rejected'=断った
    signupIp: u.signup_ip || null,
  };
}

router.get('/users', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const filter = ['all', 'online', 'banned', 'locked', 'pending'].includes(req.query.filter) ? req.query.filter : 'all';
  const sort = ['created', 'name', 'lastSeen'].includes(req.query.sort) ? req.query.sort : 'created';
  const order = req.query.order === 'asc' ? 'ASC' : 'DESC';
  const limit = intParam(req.query.limit, 1, 200, 50);
  const offset = intParam(req.query.offset, 0, 100000000, 0);

  const where = ["substr(u.username, 1, 8) != 'deleted_'"];
  const params = [];
  if (q) {
    const like = likeOf(q);
    where.push("(u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR u.user_id LIKE ? ESCAPE '\\' OR u.real_name LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like);
  }
  if (filter === 'banned') { where.push('u.banned_until > ?'); params.push(Date.now()); }
  if (filter === 'pending') where.push("u.approval = 'pending'");
  const orderBy = sort === 'name' ? `LOWER(COALESCE(t.display_name, '')) ${order}, t.id`
    : sort === 'lastSeen' ? `CASE WHEN t.last_seen IS NULL THEN 1 ELSE 0 END, t.last_seen ${order}, t.id`
    : `t.created_at ${order}, t.id`;
  const inner = `SELECT ${USER_COLS} FROM users u WHERE ${where.join(' AND ')}`;
  const isOnline = getOnlineFn();

  // online / locked はSQLで絞れないので、上限5000件を取ってJSで絞る
  if (filter === 'online' || filter === 'locked') {
    const rows = await db.all(`SELECT * FROM (${inner}) t ORDER BY ${orderBy} LIMIT 5000`, params);
    const fails = await failsFor(rows.map(u => u.username));
    const all = rows.map(u => toUser(u, fails, isOnline)).filter(u => (filter === 'online' ? u.online : u.locked));
    return res.json({ total: all.length, users: all.slice(offset, offset + limit) });
  }
  const totalRow = await db.get(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(' AND ')}`, params);
  const rows = await db.all(`SELECT * FROM (${inner}) t ORDER BY ${orderBy} LIMIT ? OFFSET ?`, [...params, limit, offset]);
  const fails = await failsFor(rows.map(u => u.username));
  res.json({ total: Number(totalRow && totalRow.n) || 0, users: rows.map(u => toUser(u, fails, isOnline)) });
}));

// id でも IDコード(user_id)でも引く。退会済みは除く
// (Googleログインのアカウントはパスワードが空なので、以前は一覧にも出ず操作もできなかった)
async function findUser(id) {
  const s = String(id).slice(0, 100);
  return db.get(
    "SELECT id, user_id, username, display_name FROM users WHERE (id = ? OR user_id = ?) AND substr(username, 1, 8) != 'deleted_'",
    [s, s]
  );
}
function userLabel(u) { return `${u.display_name || '(名前なし)'} (${u.user_id})`; }
function userTarget(u) { return { type: 'user', id: u.id, label: userLabel(u) }; }

const REPORT_SELECT = `SELECT r.id, r.kind, r.category, r.message, r.app_version, r.user_agent, r.status, r.created_at, r.claude_note, r.media_urls,
            rp.username AS reporter_username, rp.display_name AS reporter_name,
            tg.id AS target_id, tg.username AS target_username, tg.display_name AS target_name
       FROM reports r
       LEFT JOIN users rp ON rp.id = r.reporter_id
       LEFT JOIN users tg ON tg.id = r.target_id`;

function parseUrls(s) { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }

function toReport(r) {
  return {
    id: r.id, kind: r.kind, category: r.category, message: r.message,
    appVersion: r.app_version, userAgent: r.user_agent, status: r.status, createdAt: r.created_at,
    claudeNote: r.claude_note || null,
    mediaUrls: parseUrls(r.media_urls),
    reporter: { username: r.reporter_username, displayName: r.reporter_name },
    target: r.target_id ? { id: r.target_id, username: r.target_username, displayName: r.target_name } : null,
  };
}

router.get('/users/:id', asyncHandler(async (req, res) => {
  const s = String(req.params.id).slice(0, 100);
  const u = await db.get(
    `SELECT ${USER_COLS} FROM users u WHERE (u.id = ? OR u.user_id = ?) AND substr(u.username, 1, 8) != 'deleted_'`,
    [s, s]
  );
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  const fails = await failsFor([u.username]);
  const sessions = await db.all(
    'SELECT id, device, ip, created_at, last_seen_at, revoked_at, revoked_reason FROM user_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
    [u.id]
  );
  const n = async (sql, p) => (await count(sql, p)) || 0;
  const counts = {
    posts: await n('SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND deleted_at IS NULL', [u.id]),
    groups: await n('SELECT COUNT(*) AS n FROM group_members WHERE user_id = ? AND left_at IS NULL', [u.id]),
    friends: await n("SELECT COUNT(*) AS n FROM friendships WHERE status = 'accepted' AND (user_a_id = ? OR user_b_id = ?)", [u.id, u.id]),
    sentMessages: await n("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND COALESCE(msg_type, 'text') != 'notice'", [u.id])
      + await n("SELECT COUNT(*) AS n FROM group_messages WHERE sender_id = ? AND COALESCE(msg_type, 'text') != 'notice'", [u.id]),
  };
  const against = await db.all(`${REPORT_SELECT} WHERE r.target_id = ? ORDER BY r.created_at DESC LIMIT 20`, [u.id]);
  const by = await db.all(`${REPORT_SELECT} WHERE r.reporter_id = ? ORDER BY r.created_at DESC LIMIT 20`, [u.id]);
  res.json({
    user: { ...toUser(u, fails, getOnlineFn()), bio: u.bio || '', profilePic: u.profile_pic || null },
    sessions: sessions.map(x => ({ id: x.id, device: x.device, ip: x.ip, createdAt: x.created_at, lastSeenAt: x.last_seen_at, revoked: !!x.revoked_at, revokedAt: x.revoked_at || null, revokedReason: x.revoked_reason || null })),
    counts,
    reportsAgainst: against.map(toReport),
    reportsBy: by.map(toReport),
  });
}));

// 全端末からログアウトさせる
router.post('/users/:id/logout', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  await db.run('UPDATE users SET token_revoked_at = CURRENT_TIMESTAMP WHERE id = ?', [u.id]);
  await db.run("UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'admin_logout' WHERE user_id = ? AND revoked_at IS NULL", [u.id]);
  try { sessionEvents.emit('revoked', { userId: u.id }); } catch (e) {}
  await audit(req, 'user.logout', userTarget(u), '全端末ログアウト');
  res.json({ ok: true });
}));

// ログインロックを解除
router.post('/users/:id/unlock', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  await db.run('UPDATE users SET failed_login_count = 0, locked_until = 0 WHERE id = ?', [u.id]);
  const { LOGIN_POLICY, clearAccount } = require('../utils/attemptLimit');
  await clearAccount(LOGIN_POLICY, u.username);
  await audit(req, 'user.unlock', userTarget(u), 'ロック解除');
  res.json({ ok: true });
}));

// 利用停止を解除する(Googleログインのアカウントも対象)
router.post('/users/:id/unban', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  await db.run('UPDATE users SET banned_until = NULL, ban_reason = NULL WHERE id = ?', [u.id]);
  await audit(req, 'user.unban', userTarget(u), '利用停止を解除');
  res.json({ ok: true });
}));

// 利用停止にする。次のAPIから authMiddleware が弾き、接続中のWebSocketも切る
router.post('/users/:id/ban', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  const body = req.body || {};
  const hours = body.hours;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 87600) {
    return res.status(400).json({ error: '時間は1〜87600の整数で指定してください' });
  }
  if (body.reason != null && typeof body.reason !== 'string') return res.status(400).json({ error: '理由は文字列で指定してください' });
  const reason = String(body.reason || '').trim().slice(0, 200);
  const until = Date.now() + hours * 3600000;
  await db.run('UPDATE users SET banned_until = ?, ban_reason = ? WHERE id = ?', [until, reason || null, u.id]);
  try { require('../ws/wsServer').disconnectBanned(u.id, until); } catch (e) {}
  await audit(req, 'user.ban', userTarget(u), reason ? `${hours}時間: ${reason}` : `${hours}時間`);
  res.json({ ok: true, bannedUntil: until });
}));

// ---- 新規アカウントの承認(utils/approval.js) ----
// 承認待ち(または断った)アカウントの一覧。決めるための材料(本名・メール・招待した人・登録時のIP)も返す
// ?status=pending(既定) | rejected
router.get('/pending-users', asyncHandler(async (req, res) => {
  const status = req.query.status === 'rejected' ? 'rejected' : 'pending';
  const rows = await db.all(
    `SELECT ${USER_COLS} FROM users u
      WHERE u.approval = ? AND substr(u.username, 1, 8) != 'deleted_'
      ORDER BY u.created_at DESC LIMIT 200`,
    [status]
  );
  const ids = rows.map(r => r.id);
  const invites = new Map();
  const lastIps = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const qs = part.map(() => '?').join(',');
    const reds = await db.all(
      `SELECT r.user_id AS user_id, r.code AS code, r.redeemed_ms AS redeemed_ms,
              o.id AS owner_id, o.user_id AS owner_code, o.display_name AS owner_name
         FROM invite_redemptions r JOIN invite_codes c ON c.code = r.code LEFT JOIN users o ON o.id = c.owner_id
        WHERE r.user_id IN (${qs}) ORDER BY r.redeemed_ms`,
      part
    );
    for (const x of reds) {
      if (!invites.has(x.user_id)) invites.set(x.user_id, []);
      invites.get(x.user_id).push({ code: x.code, redeemedAt: Number(x.redeemed_ms) || null, inviter: x.owner_id ? { id: x.owner_id, userId: x.owner_code, displayName: x.owner_name } : null });
    }
    const ses = await db.all(`SELECT user_id, ip, created_at FROM user_sessions WHERE user_id IN (${qs}) ORDER BY created_at DESC`, part);
    for (const x of ses) if (x.ip && !lastIps.has(x.user_id)) lastIps.set(x.user_id, x.ip);
  }
  const fails = await failsFor(rows.map(u => u.username));
  const isOnline = getOnlineFn();
  res.json({
    status,
    users: rows.map(u => ({
      ...toUser(u, fails, isOnline),
      guest: /^guest_/.test(String(u.username || '')),
      invites: invites.get(u.id) || [],
      lastIp: lastIps.get(u.id) || null,
    })),
  });
}));

async function findForApproval(id) {
  const s = String(id).slice(0, 100);
  return db.get(
    "SELECT id, user_id, username, display_name, approval, signup_ip FROM users WHERE (id = ? OR user_id = ?) AND substr(username, 1, 8) != 'deleted_'",
    [s, s]
  );
}

// 承認する。承認待ちの間は止めていた「公式アカウント・招待した人と友だちになる」もここで行う。
// 一度断った人も、ここから承認し直せる(断った時に切ったセッションは戻らないので、ログインし直してもらう)
router.post('/users/:id/approve', asyncHandler(async (req, res) => {
  const u = await findForApproval(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  if (u.approval !== 'pending' && u.approval !== 'rejected') return res.status(409).json({ error: 'このアカウントは承認待ちではありません' });
  const r = await db.run("UPDATE users SET approval = NULL WHERE id = ? AND approval IN ('pending', 'rejected')", [u.id]);
  if (!r || !r.changes) return res.status(409).json({ error: 'このアカウントは承認待ちではありません' });
  await require('../utils/approval').onApproved(u.id);
  // 承認待ちの画面を開いている端末に知らせる(承認待ちの間はWebSocketに繋がっていないので、届かなくても画面が自分で確かめる)
  try { require('../ws/wsServer').broadcastToUser(u.id, { type: 'approval_granted' }); } catch (e) {}
  await audit(req, 'user.approve', userTarget(u), u.approval === 'rejected' ? '断っていた登録を承認' : '登録を承認');
  res.json({ ok: true });
}));

// 断る。そのアカウントは使えなくなり(全セッション失効)、同じメールで登録し直すこともできない。
// body: { blockIp?: true } で、登録した時の接続元(IP)も止める
router.post('/users/:id/reject', asyncHandler(async (req, res) => {
  const u = await findForApproval(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  if (u.approval !== 'pending') return res.status(409).json({ error: 'このアカウントは承認待ちではありません' });
  const body = req.body || {};
  if (body.blockIp != null && typeof body.blockIp !== 'boolean') return res.status(400).json({ error: 'blockIp は true か false で指定してください' });
  const r = await db.run("UPDATE users SET approval = 'rejected' WHERE id = ? AND approval = 'pending'", [u.id]);
  if (!r || !r.changes) return res.status(409).json({ error: 'このアカウントは承認待ちではありません' });
  await db.run('UPDATE users SET token_revoked_at = CURRENT_TIMESTAMP WHERE id = ?', [u.id]);
  await db.run("UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'admin_reject' WHERE user_id = ? AND revoked_at IS NULL", [u.id]);
  try { sessionEvents.emit('revoked', { userId: u.id }); } catch (e) {}
  let ipBlock = null;
  if (body.blockIp === true) {
    if (!u.signup_ip) ipBlock = { error: '登録した時の接続元が記録されていません' };
    else {
      const b = await require('../utils/ipBlocks').add(u.signup_ip, { reason: (u.display_name || u.user_id) + ' の登録を拒否', userId: u.id });
      if (b.error) ipBlock = { error: b.error };
      else {
        ipBlock = { cidr: b.cidr };
        try { require('../ws/wsServer').disconnectBlockedIps(); } catch (e) {}
        await audit(req, 'ip.block', userTarget(u), b.cidr + ': 登録を拒否');
      }
    }
  }
  await audit(req, 'user.reject', userTarget(u), '登録を拒否' + (ipBlock && ipBlock.cidr ? '(接続元も停止)' : ''));
  res.json({ ok: true, ipBlock });
}));

// 接続元(IP)を止める。止めた所からは、登録・ログインも含めて API と WebSocket が使えなくなる
// body: { ip: '1.2.3.4' または '1.2.3.0/24', reason?, userId? }
router.get('/ip-blocks', asyncHandler(async (req, res) => {
  res.json({ blocks: await require('../utils/ipBlocks').all() });
}));

router.post('/ip-blocks', asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (typeof body.ip !== 'string') return res.status(400).json({ error: 'IPアドレスを指定してください' });
  if (body.reason != null && typeof body.reason !== 'string') return res.status(400).json({ error: '理由は文字列で指定してください' });
  const reason = String(body.reason || '').trim().slice(0, 200);
  let target = null;
  if (body.userId != null) {
    if (typeof body.userId !== 'string') return res.status(400).json({ error: 'userId は文字列で指定してください' });
    const u = await findUser(body.userId);
    if (u) target = u;
  }
  const r = await require('../utils/ipBlocks').add(body.ip, { reason, userId: target ? target.id : null });
  if (r.error) return res.status(400).json({ error: r.error });
  // 止めた接続元の、今つながっている WebSocket も切る
  try { require('../ws/wsServer').disconnectBlockedIps(); } catch (e) {}
  await audit(req, 'ip.block', target ? userTarget(target) : { type: 'ip', id: r.cidr }, r.cidr + (reason ? ': ' + reason : ''));
  res.json({ ok: true, cidr: r.cidr });
}));

router.post('/ip-blocks/remove', asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (typeof body.ip !== 'string') return res.status(400).json({ error: 'IPアドレスを指定してください' });
  const r = await require('../utils/ipBlocks').remove(body.ip);
  if (!r.removed) return res.status(404).json({ error: 'その接続元は止めていません' });
  await audit(req, 'ip.unblock', { type: 'ip', id: r.cidr }, r.cidr);
  res.json({ ok: true, cidr: r.cidr });
}));

// 端末(セッション)を1つだけ失効させる
router.post('/users/:id/sessions/:sid/revoke', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  const sid = String(req.params.sid).slice(0, 100);
  const s = await db.get('SELECT id, device FROM user_sessions WHERE id = ? AND user_id = ?', [sid, u.id]);
  if (!s) return res.status(404).json({ error: 'セッションが見つかりません' });
  await db.run("UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'admin_revoke' WHERE id = ? AND revoked_at IS NULL", [s.id]);
  try { sessionEvents.emit('revoked', { userId: u.id, sid: s.id }); } catch (e) {}
  await audit(req, 'user.session_revoke', userTarget(u), s.device ? `端末: ${String(s.device).slice(0, 80)}` : 'セッション失効');
  res.json({ ok: true });
}));

// 2段階認証を外す。認証アプリと予備コードをなくした本人や、パスワードの無いアカウント(Google)に
// 他人が2段階認証を入れて締め出した時に、運営が本人確認をしてから戻せるようにする(以前は戻す手段が無かった)
router.post('/users/:id/2fa/reset', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  await db.run('UPDATE users SET totp_enabled = ?, totp_secret = NULL, totp_last_step = 0, backup_codes = NULL WHERE id = ?', [false, u.id]);
  await audit(req, 'user.2fa_reset', userTarget(u), '2段階認証を解除');
  res.json({ ok: true });
}));

// パスワードを強制的に再設定(全端末ログアウトも兼ねる)
router.post('/users/:id/password', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  const password = req.body && req.body.password;
  const bad = validatePassword(password, u.username);
  if (bad) return res.status(400).json({ error: bad });
  const hash = await require('../utils/passwordHash').hash(password, 12);
  await db.run('UPDATE users SET password_hash = ?, token_revoked_at = CURRENT_TIMESTAMP, failed_login_count = 0, locked_until = 0 WHERE id = ?', [hash, u.id]);
  await db.run("UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'admin_password' WHERE user_id = ? AND revoked_at IS NULL", [u.id]);
  try { sessionEvents.emit('revoked', { userId: u.id }); } catch (e) {}
  await audit(req, 'user.password', userTarget(u), 'パスワードを再設定');
  res.json({ ok: true });
}));

// アカウントを削除する(元に戻せない)。本人の退会と同じ後始末(utils/accountRemoval.js)を使う。
// 誤操作を防ぐため、body.confirm にそのユーザーのIDコードを入れさせる。運営アカウントは削除できない。
router.post('/users/:id/delete', asyncHandler(async (req, res) => {
  const u = await findUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'ユーザーが見つかりません' });
  const confirm = req.body && req.body.confirm;
  if (typeof confirm !== 'string' || confirm.trim().toUpperCase() !== String(u.user_id).toUpperCase()) {
    return res.status(400).json({ error: 'IDコードが一致しません' });
  }
  const { adminUserIds, DEFAULT_ADMINS, DEFAULT_STAFF } = require('../utils/adminNotify');
  const protectedIds = new Set([
    ...await adminUserIds('ADMIN_NOTIFY', DEFAULT_ADMINS),
    ...await adminUserIds('STAFF_USERS', DEFAULT_STAFF),
  ]);
  if (protectedIds.has(u.id)) return res.status(400).json({ error: '運営アカウントは削除できません' });
  const target = userTarget(u); // 匿名化される前に名前を控える
  await require('../utils/accountRemoval').removeAccount(u.id);
  await audit(req, 'user.delete', target, 'アカウントを削除(元に戻せない)');
  res.json({ ok: true });
}));

// ---- オンライン ----
router.get('/online', asyncHandler(async (req, res) => {
  let list = [];
  try { list = require('../ws/wsServer').onlineUsers(); } catch (e) {}
  if (!list.length) return res.json({ count: 0, users: [] });
  const ids = list.map(u => u.userId);
  const rows = [];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    rows.push(...await db.all(`SELECT id, user_id, display_name, real_name FROM users WHERE id IN (${part.map(() => '?').join(',')})`, part));
  }
  const byId = new Map(rows.map(r => [r.id, r]));
  const users = list.map(u => {
    const r = byId.get(u.userId) || {};
    return { id: u.userId, userId: r.user_id || '', displayName: r.display_name || '(不明)', realName: r.real_name || '', since: u.since, devices: u.devices };
  }).sort((a, b) => (b.since || 0) - (a.since || 0));
  res.json({ count: users.length, users });
}));

// ---- 投稿 ----
router.get('/posts', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const del = req.query.deleted === '1' || req.query.deleted === 'all' ? req.query.deleted : '0';
  const limit = intParam(req.query.limit, 1, 100, 30);
  const offset = intParam(req.query.offset, 0, 100000000, 0);
  const where = [];
  const params = [];
  if (del === '0') where.push('p.deleted_at IS NULL');
  else if (del === '1') where.push('p.deleted_at IS NOT NULL');
  if (q) {
    const like = likeOf(q);
    where.push("(p.text LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR u.user_id LIKE ? ESCAPE '\\')");
    params.push(like, like, like);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const from = `FROM posts p LEFT JOIN users u ON u.id = p.author_id ${w}`;
  const totalRow = await db.get(`SELECT COUNT(*) AS n ${from}`, params);
  const rows = await db.all(
    `SELECT p.id, p.author_id, p.text, p.media_url, p.media_type, p.created_at, p.deleted_at, p.view_count,
            u.display_name AS author_name, u.user_id AS author_user_id
       ${from} ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  res.json({
    total: Number(totalRow && totalRow.n) || 0,
    posts: rows.map(p => ({
      id: p.id, authorId: p.author_id, authorName: p.author_name || '(不明)', authorUserId: p.author_user_id || '',
      text: p.text || '', mediaUrl: p.media_url || null, mediaType: p.media_type || null,
      createdAt: p.created_at, deletedAt: p.deleted_at || null, viewCount: Number(p.view_count) || 0,
    })),
  });
}));

async function findPost(id) {
  return db.get(
    `SELECT p.id, p.text, u.display_name AS author_name FROM posts p LEFT JOIN users u ON u.id = p.author_id WHERE p.id = ?`,
    [String(id).slice(0, 100)]
  );
}
function postTarget(p) { return { type: 'post', id: p.id, label: p.author_name || '(不明)' }; }
function snippet(t) { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > 40 ? s.slice(0, 40) + '...' : s; }

router.post('/posts/:id/delete', asyncHandler(async (req, res) => {
  const p = await findPost(req.params.id);
  if (!p) return res.status(404).json({ error: '投稿が見つかりません' });
  await db.run('UPDATE posts SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL', [p.id]);
  await audit(req, 'post.delete', postTarget(p), snippet(p.text));
  res.json({ ok: true });
}));

router.post('/posts/:id/restore', asyncHandler(async (req, res) => {
  const p = await findPost(req.params.id);
  if (!p) return res.status(404).json({ error: '投稿が見つかりません' });
  await db.run('UPDATE posts SET deleted_at = NULL WHERE id = ?', [p.id]);
  await audit(req, 'post.restore', postTarget(p), snippet(p.text));
  res.json({ ok: true });
}));

// ---- 操作ログ ----
router.get('/audit', asyncHandler(async (req, res) => {
  const limit = intParam(req.query.limit, 1, 200, 50);
  const offset = intParam(req.query.offset, 0, 100000000, 0);
  const totalRow = await db.get('SELECT COUNT(*) AS n FROM admin_audit');
  const rows = await db.all(
    'SELECT id, at, action, target_type, target_id, target_label, detail FROM admin_audit ORDER BY at DESC, id DESC LIMIT ? OFFSET ?',
    [limit, offset]
  );
  res.json({
    total: Number(totalRow && totalRow.n) || 0,
    entries: rows.map(a => ({ id: a.id, at: a.at, action: a.action, targetType: a.target_type, targetId: a.target_id, targetLabel: a.target_label, detail: a.detail })),
  });
}));

// ---- 通報 ----
// バグ報告・通報の一覧。status=open|resolved|all(既定open)
router.get('/reports', asyncHandler(async (req, res) => {
  const st = ['open', 'resolved', 'all'].includes(req.query.status) ? req.query.status : 'open';
  const rows = await db.all(`${REPORT_SELECT} WHERE (? = 'all' OR r.status = ?) ORDER BY r.created_at DESC LIMIT 200`, [st, st]);
  res.json({ reports: rows.map(toReport) });
}));

router.post('/reports/:id/status', asyncHandler(async (req, res) => {
  const status = req.body && req.body.status;
  if (status !== 'open' && status !== 'resolved') return res.status(400).json({ error: 'statusが正しくありません' });
  const r = await db.get('SELECT id, kind, category FROM reports WHERE id = ?', [String(req.params.id).slice(0, 100)]);
  if (!r) return res.status(404).json({ error: '見つかりません' });
  await db.run('UPDATE reports SET status = ?, resolved_at = ' + (status === 'resolved' ? 'CURRENT_TIMESTAMP' : 'NULL') + ' WHERE id = ?', [status, r.id]);
  await audit(req, 'report.status', { type: 'report', id: r.id, label: [r.kind, r.category].filter(Boolean).join(' / ') }, status === 'resolved' ? '対応済みにした' : '未対応に戻した');
  res.json({ ok: true });
}));

// ---- 全員へのお知らせ ----
// 作った時点では送らない。sendAt(ISO)が来たら utils/announcements.js の定期処理が1回だけ送る。
// sendAt が無い・過去ならすぐ送る。dryRun: true なら保存せず、整えた結果だけ返す(文面の確認用)
const announcements = require('../utils/announcements');
function annTarget(a) { return { type: 'announcement', id: a.id, label: a.title }; }

router.post('/announcements', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const v = announcements.validateInput(body);
  if (v.error) return res.status(400).json({ error: v.error });
  if (body.dryRun === true) {
    return res.json({ dryRun: true, announcement: { ...v.value, sendAt: announcements.iso(v.value.sendAt) } });
  }
  const a = await announcements.create(v.value);
  await audit(req, 'announcement.create', annTarget(a), `送信予定 ${announcements.iso(a.send_at)}`);
  announcements.kick();
  res.json({ ok: true, announcement: announcements.toAdmin(a) });
}));

router.get('/announcements', asyncHandler(async (req, res) => {
  const rows = await announcements.list(intParam(req.query.limit, 1, 200, 50));
  res.json({ announcements: rows.map(announcements.toAdmin) });
}));

router.post('/announcements/:id/cancel', asyncHandler(async (req, res) => {
  const id = String(req.params.id).slice(0, 100);
  const r = await announcements.cancel(id);
  if (r === 'not_found') return res.status(404).json({ error: 'お知らせが見つかりません' });
  if (r === 'sent') return res.status(409).json({ error: '送信済みなので取り消せません' });
  const a = await db.get('SELECT * FROM announcements WHERE id = ?', [id]);
  await audit(req, 'announcement.cancel', annTarget(a), '送信を取り消し');
  res.json({ ok: true, announcement: announcements.toAdmin(a) });
}));

// 予約していたお知らせを今すぐ送る
router.post('/announcements/:id/send', asyncHandler(async (req, res) => {
  const id = String(req.params.id).slice(0, 100);
  const r = await announcements.sendNow(id);
  if (r === 'not_found') return res.status(404).json({ error: 'お知らせが見つかりません' });
  if (r === 'sent') return res.status(409).json({ error: '送信済みです' });
  if (r === 'cancelled') return res.status(409).json({ error: '取り消し済みです' });
  const a = await db.get('SELECT * FROM announcements WHERE id = ?', [id]);
  await audit(req, 'announcement.send', annTarget(a), '今すぐ送信');
  res.json({ ok: true, announcement: announcements.toAdmin(a) });
}));

module.exports = router;
