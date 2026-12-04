// utils/announcements.js
// 全員へのお知らせ(リリースのお知らせなど)。
//
// - 作るのは管理API(routes/admin.js)だけ。デプロイしただけで勝手に送られることは無い
// - send_at(ミリ秒)が来たら、プッシュ(Web Push + FCM)を「通知を受け取れる人」全員に1回だけ送る
// - アプリ側は GET /api/announcements/latest で最後に送ったお知らせを読み、まだ見ていなければポップアップで出す
//
// 二重送信しないように: 送る前に UPDATE ... WHERE sent_at IS NULL で「自分が取った」ことを確かめる。
// サーバーが2台あっても、再起動が重なっても、changes が 1 だった方だけが送る(取れなかった方は何もしない)。
// 取った後に落ちた時は送り直さない(全員に2回届くより、取りこぼしの方がまし)。
const { v4: uuidv4 } = require('uuid');
const db = require('../db/db');
const activity = require('./activity');

const LIMITS = { title: 60, body: 2000, pushTitle: 60, pushBody: 160, version: 30 };
const MAX_AHEAD_MS = 90 * 24 * 3600 * 1000; // 予約は90日先まで
const POPUP_DAYS = 14; // これより前に送ったお知らせはポップアップに出さない(後から入った人に古い話を見せない)

function len(s) { return Array.from(s).length; }

// 文字のチェック。改行(\n)以外の制御文字は消す。oneLine の時は改行も空白にする
function cleanText(v, { oneLine } = {}) {
  let s = String(v).replace(/\r\n?/g, '\n');
  s = s.replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, m => (m === '\t' ? ' ' : ''));
  if (oneLine) s = s.replace(/\s*\n\s*/g, ' ');
  else s = s.replace(/\n{4,}/g, '\n\n\n');
  return s.trim();
}

// 管理APIの本文を検査して、保存する形にする。だめなら { error } を返す
function validateInput(b, now = Date.now()) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: '本文の形式が正しくありません' };
  const out = {};
  const fields = [['title', true], ['body', false], ['pushTitle', true], ['pushBody', true]];
  for (const [k, oneLine] of fields) {
    let v = b[k];
    if (k === 'pushTitle' && (v === undefined || v === null || v === '')) v = b.title; // 省略時はタイトルと同じ
    if (typeof v !== 'string') return { error: `${k} は文字列で指定してください` };
    const s = cleanText(v, { oneLine });
    if (!s) return { error: `${k} が空です` };
    if (len(s) > LIMITS[k]) return { error: `${k} は${LIMITS[k]}文字までです` };
    out[k] = s;
  }
  if (b.version !== undefined && b.version !== null && b.version !== '') {
    if (typeof b.version !== 'string') return { error: 'version は文字列で指定してください' };
    const v = b.version.trim();
    if (len(v) > LIMITS.version || !/^[0-9A-Za-z.+\- ]+$/.test(v)) return { error: 'version の形式が正しくありません' };
    out.version = v;
  } else out.version = null;
  // sendAt: 無い・過去 = すぐ送る
  if (b.sendAt !== undefined && b.sendAt !== null && b.sendAt !== '') {
    if (typeof b.sendAt !== 'string') return { error: 'sendAt はISO形式の文字列で指定してください' };
    const t = Date.parse(b.sendAt);
    if (!Number.isFinite(t)) return { error: 'sendAt の日時が読めません' };
    if (t > now + MAX_AHEAD_MS) return { error: 'sendAt は90日先までです' };
    out.sendAt = Math.max(t, now);
  } else out.sendAt = now;
  return { value: out };
}

function iso(ms) { return ms == null ? null : new Date(Number(ms)).toISOString(); }

// SQLiteは 0/1、PostgreSQLは true/false で返ってくる
function isCancelled(r) { return r.cancelled === true || Number(r.cancelled) === 1; }

function toAdmin(r) {
  return {
    id: r.id, title: r.title, body: r.body, pushTitle: r.push_title, pushBody: r.push_body,
    version: r.version || null, sendAt: iso(r.send_at), sentAt: iso(r.sent_at),
    cancelled: isCancelled(r), recipients: r.recipients == null ? null : Number(r.recipients),
    createdAt: iso(r.created_at),
    status: isCancelled(r) ? 'cancelled' : r.sent_at != null ? 'sent' : 'scheduled',
  };
}

async function create(v) {
  const id = uuidv4();
  await db.run(
    'INSERT INTO announcements (id, title, body, push_title, push_body, version, send_at, cancelled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, v.title, v.body, v.pushTitle, v.pushBody, v.version, v.sendAt, false, Date.now()]
  );
  return db.get('SELECT * FROM announcements WHERE id = ?', [id]);
}

async function list(limit = 50) {
  return db.all('SELECT * FROM announcements ORDER BY created_at DESC, id DESC LIMIT ?', [limit]);
}

// まだ送っていない分だけ取り消す。戻り値: 'ok' | 'not_found' | 'sent'
async function cancel(id) {
  const r = await db.run('UPDATE announcements SET cancelled = ? WHERE id = ? AND sent_at IS NULL', [true, id]);
  if (r && r.changes) { refreshNextDue().catch(() => {}); return 'ok'; }
  const a = await db.get('SELECT sent_at FROM announcements WHERE id = ?', [id]);
  if (!a) return 'not_found';
  return a.sent_at != null ? 'sent' : 'ok'; // 取り消し済みをもう一度取り消すのは成功扱い
}

// 予約していた分を今すぐ送る。戻り値: 'ok' | 'not_found' | 'sent' | 'cancelled'
async function sendNow(id) {
  const r = await db.run('UPDATE announcements SET send_at = ? WHERE id = ? AND sent_at IS NULL AND cancelled = ?', [Date.now(), id, false]);
  if (r && r.changes) { kick(); return 'ok'; }
  const a = await db.get('SELECT sent_at, cancelled FROM announcements WHERE id = ?', [id]);
  if (!a) return 'not_found';
  return a.sent_at != null ? 'sent' : 'cancelled';
}

// アプリのポップアップ用: 最後に送った(取り消していない)お知らせ
async function latestSent(now = Date.now()) {
  return db.get(
    'SELECT id, title, body, version, sent_at FROM announcements WHERE sent_at IS NOT NULL AND sent_at >= ? AND cancelled = ? ORDER BY sent_at DESC, id DESC LIMIT 1',
    [now - POPUP_DAYS * 24 * 3600 * 1000, false]
  );
}

// 1件を「自分が送る」と決める。他のサーバー・前のtickが先に取っていたら false
async function claim(id, now = Date.now()) {
  const r = await db.run('UPDATE announcements SET sent_at = ? WHERE id = ? AND sent_at IS NULL AND cancelled = ?', [now, id, false]);
  return !!(r && r.changes === 1);
}

// 通知を受け取れる人(Web Push か FCM の登録がある)。退会済み・利用停止中は除く
async function recipientIds(now = Date.now()) {
  const rows = await db.all(
    `SELECT u.id FROM users u
      WHERE substr(u.username, 1, 8) != 'deleted_'
        AND (u.banned_until IS NULL OR u.banned_until <= ?)
        AND (EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = u.id)
          OR EXISTS (SELECT 1 FROM fcm_tokens f WHERE f.user_id = u.id))`,
    [now]
  );
  return rows.map(r => r.id);
}

const CONCURRENCY = 8;

// 全員に送る。1人の失敗で他の人を止めない。senders はテストで差し替える用
async function deliver(a, senders = {}) {
  const web = senders.web || ((uid, payload) => require('./webPush').sendPushToUser(uid, payload, { ttl: 3 * 24 * 3600, urgency: 'normal' }));
  const fcm = senders.fcm || ((uid, n) => require('./fcm').sendAnnouncementNotification(uid, n));
  const ids = await recipientIds();
  const payload = { type: 'announcement', id: a.id, title: a.push_title, body: a.push_body };
  let failed = 0;
  for (let i = 0; i < ids.length; i += CONCURRENCY) {
    await Promise.all(ids.slice(i, i + CONCURRENCY).map(async uid => {
      let bad = false;
      try { await web(uid, payload); } catch (e) { bad = true; }
      try { await fcm(uid, { id: a.id, title: a.push_title, body: a.push_body }); } catch (e) { bad = true; }
      if (bad) failed++;
    }));
  }
  await db.run('UPDATE announcements SET recipients = ? WHERE id = ?', [ids.length, a.id]).catch(() => {});
  try {
    await db.run(
      'INSERT INTO admin_audit (id, action, target_type, target_id, target_label, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [uuidv4(), 'announcement.sent', 'announcement', a.id, String(a.title).slice(0, 100), `送信先 ${ids.length}人${failed ? ` (失敗 ${failed}人)` : ''}`, null]
    );
  } catch (e) {}
  console.log(`[announce] 送信しました: ${a.id} → ${ids.length}人${failed ? ` (失敗 ${failed}人)` : ''}`);
  return { recipients: ids.length, failed };
}

let running = false;
let nextDue = null; // まだ送っていない分のうち一番早い send_at(ミリ秒)。無ければ null

async function refreshNextDue() {
  const r = await db.get('SELECT MIN(send_at) AS t FROM announcements WHERE sent_at IS NULL AND cancelled = ?', [false]);
  nextDue = r && r.t != null ? Number(r.t) : null;
  return nextDue;
}

// 1回分。時間の来た分を取って送る。送った件数を返す
async function runDue(senders) {
  if (running) return 0; // 前の回がまだ送っている途中なら重ねない
  running = true;
  let n = 0;
  try {
    const rows = await db.all(
      'SELECT id FROM announcements WHERE sent_at IS NULL AND cancelled = ? AND send_at <= ? ORDER BY send_at LIMIT 5',
      [false, Date.now()]
    );
    for (const r of rows) {
      if (!(await claim(r.id))) continue; // 他のサーバーが先に送った
      const a = await db.get('SELECT * FROM announcements WHERE id = ?', [r.id]);
      try { await deliver(a, senders); } catch (e) { console.error('[announce] deliver failed:', e && e.message); }
      n++;
    }
    await refreshNextDue();
  } catch (e) {
    console.error('[announce] tick failed:', e && e.message);
  } finally {
    running = false;
  }
  return n;
}

// 作った・今すぐ送るにした直後。30秒待たずに送る
function kick() {
  setImmediate(() => {
    refreshNextDue()
      .then(t => { if (timer && t != null && t <= Date.now()) return runDue(); })
      .catch(e => console.error('[announce] kick failed:', e && e.message));
  });
}

// 起動時に1度だけ呼ぶ。ANNOUNCE_TICK_MS で間隔を変えられる(既定30秒、最短1秒)。ANNOUNCE_SCHEDULER=off で止める
//
// 30秒おきにDBへ聞きに行くとDB(Neon)が眠れなくなるので、次に送る時刻はメモリに持っておき、
// その時刻が来るまではクエリを投げない。別のサーバーで作られた分のために、使われている間だけ10分おきに読み直す
let timer = null;
let lastRefresh = 0;
const REFRESH_MS = 10 * 60 * 1000;

function startScheduler() {
  if (timer || process.env.ANNOUNCE_SCHEDULER === 'off') return;
  const ms = Math.max(1000, parseInt(process.env.ANNOUNCE_TICK_MS, 10) || 30 * 1000);
  timer = setInterval(() => {
    const now = Date.now();
    if (now - lastRefresh > REFRESH_MS && activity.activeWithin(15 * 60 * 1000)) {
      lastRefresh = now;
      refreshNextDue().catch(() => {});
    }
    if (nextDue == null || now < nextDue) return;
    runDue().catch(e => console.error('[announce] tick error:', e && e.message));
  }, ms);
  timer.unref();
  lastRefresh = Date.now();
  // 起動時: 止まっている間に時間の来た分があれば送る
  refreshNextDue().then(t => { if (t != null && t <= Date.now()) return runDue(); }).catch(() => {});
}

function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  LIMITS, validateInput, toAdmin, create, list, cancel, sendNow, latestSent, claim, recipientIds, deliver,
  runDue, refreshNextDue, kick, startScheduler, stopScheduler, iso,
};
