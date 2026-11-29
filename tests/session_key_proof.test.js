// パスワードを盗んでログインしただけでは、鍵を登録しなくても(本人の公開鍵をそのまま登録しても)送れないこと
process.env.NODE_ENV = 'test';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const nacl = require('../public/js/nacl.min.js');
const { startServer } = require('./helpers');
const b64 = u => Buffer.from(u).toString('base64');
const dec = s => new Uint8Array(Buffer.from(s, 'base64'));
let S, A, B;
const dev = () => { const k = nacl.box.keyPair(); return { sk: k.secretKey, pk: b64(k.publicKey) }; };
const login = async u => {
  const lg = await S.req('POST', '/api/auth/login', { ip: u.ip, body: { username: u.username, password: u.password } });
  assert.ok(lg.data && lg.data.token, 'login');
  return (m, p, b) => S.req(m, p, { token: lg.data.token, body: b, ip: u.ip });
};
const msg = (to, pk) => ({ recipientId: to.userId, content: `e3:${pk}:${'A'.repeat(44)}.abcd`, encrypted: true });

before(async () => {
  S = await startServer();
  A = await S.user('skp_a', '10.9.1.1'); B = await S.user('skp_b', '10.9.1.2');
  await S.befriend(A, B);
  A.d1 = dev();
  assert.notEqual((await A.call('POST', '/api/friends/publickey', { publicKey: A.d1.pk })).data.status, 'pending');
});
after(async () => { await S.stop(); });

test('鍵のある人の新しいログインは、鍵を登録しないままでは送れない', async () => {
  const thief = await login(A);
  const r = await thief('POST', '/api/messages/send', msg(B, A.d1.pk));
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'DEVICE_PENDING');
  // 本人の(公開されている)鍵をそのまま登録しても通らない
  await thief('POST', '/api/friends/publickey', { publicKey: A.d1.pk });
  assert.equal((await thief('POST', '/api/messages/send', msg(B, A.d1.pk))).status, 403);
  // 秘密鍵なしで挑戦に答えても通らない
  const c = (await thief('POST', '/api/devices/challenge', { publicKey: A.d1.pk })).data;
  assert.equal((await thief('POST', '/api/devices/session-proof', { challengeId: c.id, answer: b64(nacl.randomBytes(32)) })).status, 403);
  assert.equal((await thief('POST', '/api/messages/send', msg(B, A.d1.pk))).status, 403);
  // 鍵の控えの上書きもできない
  assert.equal((await thief('PUT', '/api/friends/key-backup', { blob: 'x' })).status, 403);
});

test('秘密鍵を持っている本人の端末は、証明すれば送れる。前からのログインはそのまま送れる', async () => {
  const me = await login(A);
  const c = (await me('POST', '/api/devices/challenge', { publicKey: A.d1.pk })).data;
  const ans = nacl.box.open(dec(c.box), dec(c.nonce), dec(c.serverPublicKey), A.d1.sk);
  assert.equal((await me('POST', '/api/devices/session-proof', { challengeId: c.id, answer: b64(ans) })).status, 200);
  assert.equal((await me('POST', '/api/messages/send', msg(B, A.d1.pk))).status, 200);
  // 鍵を登録したログイン(最初の端末)は証明しなくても送れる
  assert.equal((await A.call('POST', '/api/messages/send', msg(B, A.d1.pk))).status, 200);
});

test('端末の鍵がまだ無い人は、ログインし直しても送れる', async () => {
  const again = await login(B);
  assert.equal((await again('POST', '/api/messages/send', { recipientId: A.userId, content: 'hi' })).status, 200);
});
