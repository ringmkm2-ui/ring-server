// 2026-11 のセキュリティ点検で直した穴の確認
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');
const clientIp = require('../utils/clientIp');

let S;
before(async () => { S = await startServer({ CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' }); });
after(() => S && S.stop());

test('CF-Connecting-IP は直前の相手が Cloudflare の時だけ信じる', () => {
  assert.equal(clientIp.resolve('104.16.1.1', { 'cf-connecting-ip': '203.0.113.5' }), '203.0.113.5');
  assert.equal(clientIp.resolve('2606:4700::1', { 'cf-connecting-ip': '2001:db8::5' }), '2001:db8::5');
  assert.equal(clientIp.resolve('198.51.100.7', { 'cf-connecting-ip': '203.0.113.5' }), '198.51.100.7', 'Cloudflare以外から来た偽のヘッダーは無視');
  assert.equal(clientIp.resolve('104.16.1.1', { 'cf-connecting-ip': 'not-an-ip' }), '104.16.1.1');
});

test('アップロードの署名は1回ごとに別のファイル名(public_id)に縛られる', async () => {
  const a = await S.user('SgA');
  const r1 = await a.call('POST', '/api/media/sign', { folder: 'brochat/posts/' + a.userId });
  const r2 = await a.call('POST', '/api/media/sign', { folder: 'brochat/posts/' + a.userId });
  assert.equal(r1.status, 200); assert.equal(r2.status, 200);
  assert.match(r1.data.publicId, /^[0-9a-f]{24}$/);
  assert.notEqual(r1.data.publicId, r2.data.publicId);
});

test('本文のJSONに入れた他所の mediaUrl / media は断る', async () => {
  const a = await S.user('JmA'); const b = await S.user('JmB');
  await S.befriend(a, b);
  const send = content => a.call('POST', '/api/messages/send', { recipientId: b.userId, content });
  const bad1 = await send(JSON.stringify({ text: '', mediaType: 'image', mediaUrl: 'https://res.cloudinary.com/attacker-cloud/image/upload/x.png' }));
  assert.equal(bad1.status, 400);
  const bad2 = await send(JSON.stringify({ text: '', mediaType: 'image', media: 'https://tracker.example/pixel.png' }));
  assert.equal(bad2.status, 400);
  const bad3 = await send(JSON.stringify({ text: '', mediaType: 'image', mediaUrl: 'https://res.cloudinary.com/a6rxinoz/image/fetch/https:%2F%2Ftracker.example%2Fx.png' }));
  assert.equal(bad3.status, 400, 'fetch 型は自分のクラウド名でも断る');
  const ok = await send('{ふつうの文}');
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
});

test('ブロックし合っている相手の投稿には、いいね・コメントできない', async () => {
  const a = await S.user('PbA'); const b = await S.user('PbB');
  const p = (await a.call('POST', '/api/posts', { text: 'hello' })).data.post;
  await a.call('POST', '/api/friends/block', { userId: b.userId });
  assert.equal((await b.call('POST', `/api/posts/${p.id}/like`)).status, 404);
  assert.equal((await b.call('POST', `/api/posts/${p.id}/comments`, { text: 'hi' })).status, 404);
});

test('2段階認証の有効化でも、パスワードは1人15分8回までしか試せない', async () => {
  const a = await S.user('TfA');
  assert.equal((await a.call('POST', '/api/auth/2fa/setup', {})).status, 200);
  let last;
  for (let i = 0; i < 9; i++) last = await a.call('POST', '/api/auth/2fa/enable', { password: 'wrong-' + i, code: '000000' });
  assert.equal(last.status, 429);
  // 正しいパスワードでも、ロック中は照合しない
  const locked = await a.call('POST', '/api/auth/2fa/enable', { password: a.password, code: '000000' });
  assert.equal(locked.status, 429);
});

test('通話の翻訳・要約はゲストには使わせない', async () => {
  const host = await S.user('CaHost');
  const code = (await host.call('POST', '/api/invites', {})).data.invite.code;
  const r = await S.req('POST', '/api/auth/register-invite', { body: { code, displayName: 'Guesty', realName: '田中 太郎' } });
  assert.equal(r.status, 200, JSON.stringify(r));
  const g = r.data;
  const t = await S.req('POST', '/api/call-assist/translate', { token: g.token, body: { text: 'hello', targetLanguage: '日本語' } });
  assert.equal(t.status, 403);
});
