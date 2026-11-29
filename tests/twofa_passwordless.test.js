// パスワードの無いアカウントに、トークンを盗んだ人が2段階認証を入れて本人を締め出せないこと。運営は2段階認証を外せること
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, sleep } = require('./helpers');
const { startSmtpSink } = require('./smtp_sink');

const KEY = 'twofa-admin-key-0123456789abcdef';
let S, smtp;
before(async () => {
  smtp = await startSmtpSink();
  S = await startServer({ ...smtp.env, ADMIN_API_KEY: KEY, EMAIL_CODE_COOLDOWN_MS: '1' });
});
after(async () => { if (S) await S.stop(); if (smtp) await smtp.close(); });

const rnd = () => Math.random().toString(36).slice(2, 10);
async function waitCode(to, after = 0) {
  for (let i = 0; i < 50; i++) { const c = smtp.lastCode(to); if (c && smtp.mails.length > after) return c; await sleep(100); }
  throw new Error('mail did not arrive');
}
// メールの設定がある時の登録は、届いたコードで確認してから使える
async function user(name) {
  const username = `tp_${rnd()}${rnd()}@example.com`, password = 'Vq8!mZ' + rnd() + 'xL2';
  let data = (await S.req('POST', '/api/auth/register', { body: { username, password, displayName: name, realName: '山田 太郎' } })).data;
  if (data.needsVerification) data = (await S.req('POST', '/api/auth/verify-email', { body: { username, code: await waitCode(username), password } })).data;
  assert.ok(data.token, JSON.stringify(data));
  const u = { ...data, username, password };
  u.call = (m, p, body) => S.req(m, p, { token: u.token, body });
  return u;
}

test('ゲスト(パスワードもメールも無い)は2段階認証を入れられない', async () => {
  const host = await user('TpHost');
  const code = (await host.call('POST', '/api/invites', {})).data.invite.code;
  const g = (await S.req('POST', '/api/auth/register-invite', { body: { code, displayName: 'G', realName: '田中 太郎' } })).data;
  const r = await S.req('POST', '/api/auth/2fa/setup', { token: g.token, body: {} });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'GUEST_NO_2FA');
});

test('パスワードの無いメールのアカウントは、メールのコードが無いと有効にできない', { skip: !process.env.TEST_DATABASE_URL && 'PostgreSQL の時だけ(DBを直接書き換える)' }, async () => {
  const a = await user('TpG');
  const { Client } = require('pg'); const c = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await c.connect(); await c.query("UPDATE users SET password_hash = '' WHERE id = $1", [a.userId]); await c.end();
  const before = smtp.mails.length;
  const s = await a.call('POST', '/api/auth/2fa/setup', {});
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.needsEmailCode, true);
  await sleep(500);
  const mailCode = await waitCode(a.username, before);
  // メールのコードが無い・違う
  let r = await a.call('POST', '/api/auth/2fa/enable', { code: '000000' });
  assert.equal(r.status, 403); assert.equal(r.data.code, 'EMAIL_CODE_REQUIRED');
  r = await a.call('POST', '/api/auth/2fa/enable', { code: '000000', emailCode: mailCode === '111111' ? '222222' : '111111' });
  assert.equal(r.status, 403);
  // 正しいメールのコードなら、次は認証アプリのコードの確認に進む(ここでは違うコードなので400)
  r = await a.call('POST', '/api/auth/2fa/enable', { code: '000000', emailCode: mailCode });
  assert.equal(r.status, 400);
});

test('運営は2段階認証を外せる(記録が残る)', async () => {
  const a = await user('TpR');
  // 有効になっている状態を作る代わりに、外す操作が成功し、監査記録に残ることを見る
  const r = await fetch(S.base + `/api/admin/users/${a.userId}/2fa/reset`, { method: 'POST', headers: { 'x-admin-key': KEY, 'x-forwarded-for': '9.9.9.9', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 200);
  const au = await (await fetch(S.base + '/api/admin/audit', { headers: { 'x-admin-key': KEY, 'x-forwarded-for': '9.9.9.9' } })).json();
  assert.ok(JSON.stringify(au).includes('user.2fa_reset'));
  // 鍵なしでは外せない
  const bad = await fetch(S.base + `/api/admin/users/${a.userId}/2fa/reset`, { method: 'POST', headers: { 'x-forwarded-for': '9.9.9.8' } });
  assert.equal(bad.status, 401);
});
