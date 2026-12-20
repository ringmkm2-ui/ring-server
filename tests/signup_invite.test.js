// 2026-12-20: 招待なしの登録・BAN後のログイン・利用者の本当のIP・接続元の停止
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer } = require('./helpers');
const clientIp = require('../utils/clientIp');

const KEY = 'signup-invite-test-key-0123456789abcdef';

test('利用者のIP: Render内部の中継(10.x)とCloudflareを飛ばし、左側の偽の値は信じない', () => {
  const f = clientIp.fromParts;
  // Render: 利用者, Render入口(Cloudflare), 内部の中継 / 接続の相手も内部
  assert.equal(f('10.1.2.3', '203.0.113.5, 104.16.1.1, 10.197.49.133', { 'cf-connecting-ip': '203.0.113.5' }), '203.0.113.5');
  // 利用者が左に偽のIPを書いても、入口(Cloudflare)が付けた CF-Connecting-IP を使う
  assert.equal(f('10.1.2.3', '6.6.6.6, 203.0.113.5, 104.16.1.1, 10.197.49.133', { 'cf-connecting-ip': '203.0.113.5' }), '203.0.113.5');
  // 入口がCloudflareでない時は、内部を飛ばした最初の外のアドレス。左の偽の値は見ない
  assert.equal(f('10.3.3.3', '6.6.6.6, 198.51.100.9, 10.2.2.2', {}), '198.51.100.9');
  // Cloudflare以外の外のアドレスから来た CF-Connecting-IP は信じない
  assert.equal(f('10.3.3.3', '198.51.100.9, 10.2.2.2', { 'cf-connecting-ip': '7.7.7.7' }), '198.51.100.9');
  // X-Forwarded-For が無い内部からの接続: Render入口の付けた CF-Connecting-IP
  assert.equal(f('10.3.3.3', '', { 'cf-connecting-ip': '203.0.113.8' }), '203.0.113.8');
  // 手元(テスト): 127.0.0.1 からの X-Forwarded-For
  assert.equal(f('127.0.0.1', '11.1.1.1', {}), '11.1.1.1');
  assert.equal(f('::ffff:127.0.0.1', '', {}), '127.0.0.1');
  // 壊れた値があれば、それより左は信じない
  assert.equal(f('127.0.0.1', '11.1.1.1, not-an-ip', {}), '127.0.0.1');
  assert.equal(clientIp.isInternal('10.197.49.133'), true);
  assert.equal(clientIp.isInternal('203.0.113.5'), false);
});

let S, inviter, code;
const adm = async (method, p, body, ip = '9.9.9.9') => {
  const x = await fetch(S.base + '/api/admin' + p, { method, headers: { 'x-admin-key': KEY, 'x-forwarded-for': ip, 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await x.json(); } catch (_) {}
  return { status: x.status, data };
};
const pw = () => 'Vq8!mZ' + Math.random().toString(36).slice(2, 8) + 'xL2';
const email = () => `t_${Math.random().toString(36).slice(2, 10)}@example.com`;

test.before(async () => {
  // 招待する人は、コード無しで登録できる設定で先に作っておき、同じDBで招待必須に切り替える
  const S0 = await startServer({ SIGNUP_REQUIRES_INVITE: '0' });
  inviter = await S0.user('Inviter');
  const inv = await inviter.call('POST', '/api/invites', { maxUses: 10, expiresInDays: 7 });
  assert.equal(inv.status, 200, JSON.stringify(inv));
  code = inv.data.invite.code;
  const dbFile = S0.dbFile;
  await S0.stop(true);
  S = await startServer({ SIGNUP_REQUIRES_INVITE: '1', ADMIN_API_KEY: KEY }, { dbFile });
});
test.after(async () => { if (S) await S.stop(); });

test('招待コード無し・間違ったコードでは登録できない(メール・Google)', async () => {
  const base = { username: email(), password: pw(), displayName: 'X', realName: '山田 太郎' };
  const none = await S.req('POST', '/api/auth/register', { body: base });
  assert.equal(none.status, 403);
  assert.equal(none.data.needsInvite, true);
  assert.ok(!none.data.token);
  const bad = await S.req('POST', '/api/auth/register', { body: { ...base, inviteCode: 'ZZZZ-ZZZZ' } });
  assert.equal(bad.status, 404);
  // 作りかけのアカウントも残らない(同じメールで、正しいコードならそのまま登録できる)
  const ok = await S.req('POST', '/api/auth/register', { body: { ...base, inviteCode: code } });
  assert.equal(ok.status, 200, JSON.stringify(ok));
  assert.ok(ok.data.token);
  // Googleの新規登録も、コードが無ければ検証より前でも後でも作られない(偽トークンは401)
  const g = await S.req('POST', '/api/auth/google', { body: { idToken: 'bad.token.x' } });
  assert.equal(g.status, 401);
});

test('招待コードで登録すると、コードの持ち主と友だちになり、人数が1つ減る', async () => {
  const username = email();
  const r = await S.req('POST', '/api/auth/register', { body: { username, password: pw(), displayName: 'Newbie', realName: '田中 花子', inviteCode: code.slice(0, 4) + '-' + code.slice(4).toLowerCase() } });
  assert.equal(r.status, 200, JSON.stringify(r));
  const friends = await S.req('GET', '/api/friends/list', { token: r.data.token });
  assert.equal(friends.status, 200);
  const list = Array.isArray(friends.data) ? friends.data : (friends.data.friends || []);
  assert.ok(list.some(f => f.userId === inviter.userId || f.id === inviter.userId), '招待した人と友だちになっていない: ' + JSON.stringify(friends.data).slice(0, 300));
  const mine = await S.req('GET', '/api/invites', { token: inviter.token, ip: inviter.ip });
  const row = mine.data.codes.find(i => i.code === code);
  assert.ok(row && row.uses >= 2, JSON.stringify(mine.data).slice(0, 300));
});

test('BAN中はログインしても新しいセッションができない。持っていたトークンも使えない', async () => {
  const username = email(), password = pw();
  const r = await S.req('POST', '/api/auth/register', { ip: '11.50.0.1', body: { username, password, displayName: 'Banme', realName: '佐藤 一郎', inviteCode: code } });
  assert.equal(r.status, 200);
  const ban = await adm('POST', `/users/${r.data.userId}/ban`, { hours: 24, reason: 'test' });
  assert.equal(ban.status, 200);
  const before = (await adm('GET', `/users/${r.data.userId}`)).data.sessions.length;
  const login = await S.req('POST', '/api/auth/login', { ip: '11.50.0.2', body: { username, password } });
  assert.equal(login.status, 403);
  assert.equal(login.data.banned, true);
  assert.ok(!login.data.token);
  const after = (await adm('GET', `/users/${r.data.userId}`)).data.sessions.length;
  assert.equal(after, before, 'BAN中なのにセッションが増えた');
  const old = await S.req('GET', '/api/friends/list', { token: r.data.token, ip: '11.50.0.1' });
  assert.equal(old.status, 403);
  // パスワードが違う時は、BAN中かどうかを出さない
  const wrong = await S.req('POST', '/api/auth/login', { ip: '11.50.0.3', body: { username, password: 'wrong-password-123' } });
  assert.equal(wrong.status, 401);
  assert.ok(!wrong.data.banned);
  // 解除すればまたログインできる
  assert.equal((await adm('POST', `/users/${r.data.userId}/unban`)).status, 200);
  assert.equal((await S.req('POST', '/api/auth/login', { ip: '11.50.0.4', body: { username, password } })).status, 200);
});

test('停止画面の管理キーは、接続元を変えてもアカウントごとに1日5回まで', async () => {
  const u = await S.req('POST', '/api/auth/register', { body: { username: email(), password: pw(), displayName: 'Guess', realName: '鈴木 次郎', inviteCode: code } });
  assert.equal(u.status, 200);
  const codes = [];
  for (let i = 0; i < 7; i++) {
    const x = await S.req('POST', '/api/moderation/unban-self', { token: u.data.token, ip: `11.60.${i}.1`, body: { key: 'wrong-key-' + i } });
    codes.push(x.status);
  }
  assert.deepEqual(codes.slice(0, 5), [401, 401, 401, 401, 401]);
  assert.equal(codes[5], 429);
});

test('管理者が止めた接続元からは、登録・ログイン・APIが使えない。管理APIと他の接続元は使える', async () => {
  const blocked = '203.0.113.77';
  // 内部のアドレスや広すぎる範囲は止められない
  assert.equal((await adm('POST', '/ip-blocks', { ip: '10.197.49.133' })).status, 400);
  assert.equal((await adm('POST', '/ip-blocks', { ip: '203.0.0.0/8' })).status, 400);
  assert.equal((await adm('POST', '/ip-blocks', { ip: 'abc' })).status, 400);
  const add = await adm('POST', '/ip-blocks', { ip: blocked, reason: 'test', userId: inviter.userId });
  assert.equal(add.status, 200, JSON.stringify(add));
  assert.equal(add.data.cidr, blocked + '/32');
  const list = await adm('GET', '/ip-blocks');
  assert.ok(list.data.blocks.some(b => b.cidr === blocked + '/32' && b.userId === inviter.userId));

  const reg = await S.req('POST', '/api/auth/register', { ip: blocked, body: { username: email(), password: pw(), displayName: 'B', realName: '高橋 三郎', inviteCode: code } });
  assert.equal(reg.status, 403);
  assert.equal(reg.data.ipBlocked, true);
  const login = await S.req('POST', '/api/auth/login', { ip: blocked, body: { username: inviter.username, password: inviter.password } });
  assert.equal(login.status, 403);
  const api = await S.req('GET', '/api/friends/list', { token: inviter.token, ip: blocked });
  assert.equal(api.status, 403);
  // 別の接続元からは普通に使える
  assert.equal((await S.req('GET', '/api/friends/list', { token: inviter.token, ip: '11.70.0.1' })).status, 200);
  // 止めた接続元からでも管理APIは使える(自分のIPを止めても戻せるように)
  assert.equal((await adm('GET', '/ip-blocks', undefined, blocked)).status, 200);
  // WebSocket も繋がらない
  const closed = await new Promise(resolve => {
    const ws = new WebSocket(S.base.replace('http', 'ws') + '/ws', { headers: { 'x-forwarded-for': blocked } });
    ws.on('close', (c) => resolve(c));
    ws.on('error', () => resolve('error'));
    setTimeout(() => resolve('timeout'), 5000);
  });
  assert.equal(closed, 1008);

  assert.equal((await adm('POST', '/ip-blocks/remove', { ip: blocked })).status, 200);
  assert.equal((await S.req('GET', '/api/friends/list', { token: inviter.token, ip: blocked })).status, 200);
  assert.equal((await adm('POST', '/ip-blocks/remove', { ip: blocked })).status, 404);
});
