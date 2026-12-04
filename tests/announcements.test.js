// 全員へのお知らせ(routes/admin.js の /announcements、utils/announcements.js、GET /api/announcements/latest)。
//  前半: 実サーバー(管理キーあり、定期処理は1秒おき)で API を通して確かめる
//  後半: 送信の定期処理だけを同じプロセスで動かし、送り先・二重送信しないこと・1人の失敗で止まらないことを確かめる
//        (FCM は fcm._setSenderForTest、Web Push は deliver に渡す関数で差し替える)
process.env.NODE_ENV = 'test';
const os = require('os');
const fs = require('fs');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brochat-announce-'));
// 後半で読む db はこのファイルを使う(前半のサーバーは helpers が別のファイルを渡す)
process.env.SQLITE_FILE = path.join(tmp, 'ann.sqlite');
delete process.env.DATABASE_URL;
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.VAPID_PRIVATE_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, sleep } = require('./helpers');

const KEY = 'announce-test-key-0123456789abcdef';
let S;
let alice;

async function adm(method, p, body, { key = KEY, ip = '9.9.9.9', headers = {} } = {}) {
  const h = { 'x-forwarded-for': ip, 'content-type': 'application/json', ...headers };
  if (key !== null) h['x-admin-key'] = key;
  const x = await fetch(S.base + '/api/admin' + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await x.json(); } catch (_) {}
  return { status: x.status, data };
}
const VALID = () => ({ title: 'アップデート', body: '1行目\n2行目\n\n- 直したこと', pushTitle: 'Bro Chat 更新', pushBody: '新しい機能が使えます' });
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(200);
  }
}
async function getAnn(id) {
  const r = await adm('GET', '/announcements');
  return r.data.announcements.find(a => a.id === id);
}

test.before(async () => {
  S = await startServer({ ADMIN_API_KEY: KEY, ANNOUNCE_TICK_MS: '1000' });
  alice = await S.user('Alice');
  // 通知の登録がある人だけが送り先(FCMの鍵は無いのでテストでは実際には送られない)
  const r = await alice.call('POST', '/api/push/fcm-register', { token: 'fcm-token-alice-1' });
  assert.equal(r.status, 200, JSON.stringify(r));
});
test.after(async () => {
  if (S) await S.stop();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
});

test('管理キーが無い・違う・ユーザーのトークンでは作れない/読めない', async () => {
  let n = 0;
  for (const [m, p] of [['POST', '/announcements'], ['GET', '/announcements'], ['POST', '/announcements/x/cancel'], ['POST', '/announcements/x/send']]) {
    const body = m === 'POST' ? VALID() : undefined;
    const none = await adm(m, p, body, { key: null, ip: `7.7.${n}.1` });
    const bad = await adm(m, p, body, { key: KEY + 'x', ip: `7.7.${n}.2` });
    const user = await adm(m, p, body, { key: null, ip: `7.7.${n}.3`, headers: { authorization: 'Bearer ' + alice.token } });
    n++;
    assert.equal(none.status, 401, m + ' ' + p);
    assert.equal(bad.status, 401, m + ' ' + p);
    assert.equal(user.status, 401, m + ' ' + p);
  }
  // ふつうのユーザー向けの latest はログインが要る
  const anon = await S.req('GET', '/api/announcements/latest');
  assert.equal(anon.status, 401);
});

test('入力の検査: 長さ・型・日時・version', async () => {
  const cases = [
    [{ ...VALID(), title: '' }, 'title'],
    [{ ...VALID(), title: 'あ'.repeat(61) }, 'title'],
    [{ ...VALID(), body: 'x'.repeat(2001) }, 'body'],
    [{ ...VALID(), body: undefined }, 'body'],
    [{ ...VALID(), pushTitle: 'p'.repeat(61) }, 'pushTitle'],
    [{ ...VALID(), pushBody: 'p'.repeat(161) }, 'pushBody'],
    [{ ...VALID(), pushBody: '   ' }, 'pushBody'],
    [{ ...VALID(), title: 123 }, 'title'],
    [{ ...VALID(), sendAt: 'あした' }, 'sendAt'],
    [{ ...VALID(), sendAt: 12345 }, 'sendAt'],
    [{ ...VALID(), sendAt: new Date(Date.now() + 200 * 24 * 3600 * 1000).toISOString() }, 'sendAt'],
    [{ ...VALID(), version: '<b>1</b>' }, 'version'],
  ];
  for (const [body, field] of cases) {
    const r = await adm('POST', '/announcements', body);
    assert.equal(r.status, 400, field + ' ' + JSON.stringify(r.data));
    assert.ok(r.data.error.includes(field), r.data.error);
  }
  // ちょうど上限は通る(dryRun なので保存しない)。絵文字は1文字に数える
  const before = (await adm('GET', '/announcements')).data.announcements.length;
  const ok = await adm('POST', '/announcements', {
    title: '😀'.repeat(60), body: 'b'.repeat(2000), pushTitle: 't'.repeat(60), pushBody: 'p'.repeat(160), version: '1.2.3', dryRun: true,
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.dryRun, true);
  assert.equal((await adm('GET', '/announcements')).data.announcements.length, before);
  // 制御文字は消え、改行は本文だけ残る。pushTitle を省くとタイトルと同じ。タイトルの改行は空白に
  const dry = await adm('POST', '/announcements', { title: 'A\nB', body: 'x\r\ny\u0007z', pushBody: 'p\nq', dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.data));
  assert.equal(dry.data.announcement.title, 'A B');
  assert.equal(dry.data.announcement.body, 'x\nyz');
  assert.equal(dry.data.announcement.pushTitle, 'A B');
  assert.equal(dry.data.announcement.pushBody, 'p q');
});

let sentId;
test('sendAt なし = すぐ送る。latest で読めて、改行がそのまま。操作ログが残る', async () => {
  const r = await adm('POST', '/announcements', { ...VALID(), version: '1.40.0' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  sentId = r.data.announcement.id;
  // sent_at は送り始めに付き、recipients と操作ログ(announcement.sent)は送り終わってから書かれるので、そこまで待つ
  const a = await waitFor(async () => { const x = await getAnn(sentId); return x && x.status === 'sent' && x.recipients != null ? x : null; });
  assert.ok(a, 'sent');
  assert.ok(a.sentAt);
  assert.equal(a.recipients, 1); // FCM を登録した alice だけ
  const l = await alice.call('GET', '/api/announcements/latest');
  assert.equal(l.status, 200);
  assert.deepEqual(
    { id: l.data.announcement.id, title: l.data.announcement.title, body: l.data.announcement.body, version: l.data.announcement.version },
    { id: sentId, title: 'アップデート', body: '1行目\n2行目\n\n- 直したこと', version: '1.40.0' }
  );
  assert.ok(l.data.announcement.sentAt);
  assert.equal(l.data.announcement.pushTitle, undefined); // アプリにはポップアップ用の分だけ
  const acts = await waitFor(async () => {
    const audit = await adm('GET', '/audit?limit=50');
    const xs = audit.data.entries.filter(e => e.targetId === sentId).map(e => e.action);
    return xs.includes('announcement.sent') ? xs : null;
  }) || [];
  assert.ok(acts.includes('announcement.create'), acts.join(','));
  assert.ok(acts.includes('announcement.sent'), acts.join(','));
});

test('予約した分は時間が来るまで送らない。latest は送った分だけを返す', async () => {
  const at = new Date(Date.now() + 3600 * 1000).toISOString();
  const r = await adm('POST', '/announcements', { ...VALID(), title: '予約', sendAt: at });
  assert.equal(r.status, 200);
  assert.equal(r.data.announcement.status, 'scheduled');
  assert.equal(r.data.announcement.sendAt, at);
  await sleep(2500); // 定期処理(1秒おき)が何回か回っても送られない
  const a = await getAnn(r.data.announcement.id);
  assert.equal(a.status, 'scheduled');
  assert.equal(a.sentAt, null);
  const l = await alice.call('GET', '/api/announcements/latest');
  assert.equal(l.data.announcement.id, sentId);
  // 今すぐ送る にすると送られ、latest がこちらに変わる
  const s = await adm('POST', `/announcements/${r.data.announcement.id}/send`);
  assert.equal(s.status, 200);
  const done = await waitFor(async () => { const x = await getAnn(r.data.announcement.id); return x && x.status === 'sent' ? x : null; });
  assert.ok(done);
  const l2 = await alice.call('GET', '/api/announcements/latest');
  assert.equal(l2.data.announcement.id, r.data.announcement.id);
  assert.equal((await adm('POST', `/announcements/${r.data.announcement.id}/send`)).status, 409);
  sentId = r.data.announcement.id;
});

test('取り消し: 送る前なら取り消せて、送られない。送った後・存在しない分は断る', async () => {
  const r = await adm('POST', '/announcements', { ...VALID(), title: '取り消す分', sendAt: new Date(Date.now() + 2000).toISOString() });
  const id = r.data.announcement.id;
  const c = await adm('POST', `/announcements/${id}/cancel`);
  assert.equal(c.status, 200);
  assert.equal(c.data.announcement.status, 'cancelled');
  assert.equal((await adm('POST', `/announcements/${id}/cancel`)).status, 200); // 2回目も成功扱い
  assert.equal((await adm('POST', `/announcements/${id}/send`)).status, 409);
  await sleep(3500); // 予定時刻を過ぎても送られない
  const a = await getAnn(id);
  assert.equal(a.status, 'cancelled');
  assert.equal(a.sentAt, null);
  const l = await alice.call('GET', '/api/announcements/latest');
  assert.equal(l.data.announcement.id, sentId);
  assert.equal((await adm('POST', `/announcements/${sentId}/cancel`)).status, 409);
  assert.equal((await adm('POST', '/announcements/nope/cancel')).status, 404);
  const audit = await adm('GET', '/audit?limit=50');
  assert.ok(audit.data.entries.some(e => e.targetId === id && e.action === 'announcement.cancel'));
});

// ---- 後半: 送信処理を同じプロセスで ----
test('送信: 届け先は通知の登録がある人だけ。2回(同時でも)回しても1回しか送らない', async () => {
  const db = require('../db/db');
  await db.initDB();
  const fcm = require('../utils/fcm');
  const ann = require('../utils/announcements');
  const fcmSent = [];
  fcm._setSenderForTest(async msg => { fcmSent.push(msg); });
  const webSent = [];
  const senders = {
    web: async (uid, payload) => { webSent.push([uid, payload]); if (uid === 'u1') throw new Error('boom'); return 1; },
  };

  const addUser = (id, username, extra = '') =>
    db.run(`INSERT INTO users (id, user_id, username, password_hash${extra ? ', banned_until' : ''}) VALUES (?, ?, ?, 'x'${extra ? ', ?' : ''})`,
      extra ? [id, id.toUpperCase(), username, extra] : [id, id.toUpperCase(), username]);
  await addUser('u1', 'u1@example.com');
  await addUser('u2', 'u2@example.com');
  await addUser('u3', 'u3@example.com', Date.now() + 3600 * 1000); // 利用停止中
  await addUser('u4', 'deleted_u4');                                // 退会済み
  await addUser('u5', 'u5@example.com');                            // 通知の登録なし
  await fcm.saveToken('u1', 'tok-u1');
  await fcm.saveToken('u2', 'tok-u2');
  await fcm.saveToken('u3', 'tok-u3');
  await fcm.saveToken('u4', 'tok-u4');
  await db.run("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES ('ps1', 'u2', 'https://fcm.googleapis.com/x', 'k', 'a')");

  assert.deepEqual((await ann.recipientIds()).sort(), ['u1', 'u2']);

  const now = Date.now();
  const due = await ann.create({ title: 'T', body: 'B', pushTitle: 'PT', pushBody: 'PB', version: null, sendAt: now - 1000 });
  const future = await ann.create({ title: 'F', body: 'B', pushTitle: 'PF', pushBody: 'PB', version: null, sendAt: now + 3600 * 1000 });
  const cancelled = await ann.create({ title: 'C', body: 'B', pushTitle: 'PC', pushBody: 'PB', version: null, sendAt: now - 500 });
  assert.equal(await ann.cancel(cancelled.id), 'ok');

  // 同時に2回 + もう1回
  const [a, b] = await Promise.all([ann.runDue(senders), ann.runDue(senders)]);
  const c = await ann.runDue(senders);
  assert.equal(a + b + c, 1);
  assert.equal(await ann.claim(due.id), false); // 別のサーバーが後から取ろうとしても取れない

  // u1 の Web Push が失敗しても u2 には届き、FCM は u1・u2 に1回ずつ
  assert.deepEqual(webSent.map(x => x[0]).sort(), ['u1', 'u2']);
  assert.deepEqual(webSent[0][1], { type: 'announcement', id: due.id, title: 'PT', body: 'PB' });
  assert.deepEqual(fcmSent.map(m => m.token).sort(), ['tok-u1', 'tok-u2']);
  const d = fcmSent[0].data;
  assert.equal(d.type, 'message'); // 今のAPKでも通知に出る形
  assert.equal(d.kind, 'announcement');
  assert.equal(d.announce_id, due.id);
  assert.equal(d.sender_name, 'PT');
  assert.equal(d.content, 'PB');

  const rows = await db.all('SELECT id, sent_at, recipients FROM announcements');
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.ok(byId[due.id].sent_at);
  assert.equal(Number(byId[due.id].recipients), 2);
  assert.equal(byId[future.id].sent_at, null);
  assert.equal(byId[cancelled.id].sent_at, null);
  assert.equal((await ann.latestSent()).id, due.id);
  assert.equal(await ann.cancel(due.id), 'sent');
});
