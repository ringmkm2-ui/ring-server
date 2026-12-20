// 2026-12-20: 新しいアカウントは管理者が承認するまで使えない(utils/approval.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer } = require('./helpers');

const KEY = 'approval-test-key-0123456789abcdef';

let S, inviter, oldUser, code;
const adm = async (method, p, body) => {
  const x = await fetch(S.base + '/api/admin' + p, { method, headers: { 'x-admin-key': KEY, 'x-forwarded-for': '9.9.9.9', 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await x.json(); } catch (_) {}
  return { status: x.status, data };
};
const pw = () => 'Vq8!mZ' + Math.random().toString(36).slice(2, 8) + 'xL2';
const email = () => `t_${Math.random().toString(36).slice(2, 10)}@example.com`;
const friendIds = async (token, ip) => {
  const r = await S.req('GET', '/api/friends/list', { token, ip });
  assert.equal(r.status, 200, JSON.stringify(r));
  const list = Array.isArray(r.data) ? r.data : (r.data.friends || []);
  return list.map(f => f.userId || f.id);
};
// WebSocket で認証して、サーバーから最初に来た物と、閉じた時のコードを返す
function wsAuth(token, ip) {
  return new Promise(resolve => {
    const ws = new WebSocket(S.base.replace('http', 'ws') + '/ws', { headers: { 'x-forwarded-for': ip } });
    const got = [];
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.on('message', raw => { try { got.push(JSON.parse(raw.toString()).type); } catch (_) {} if (got.includes('auth_ok')) { ws.close(); } });
    ws.on('close', c => resolve({ got, code: c }));
    ws.on('error', () => resolve({ got, code: 'error' }));
    setTimeout(() => { try { ws.close(); } catch (_) {} resolve({ got, code: 'timeout' }); }, 6000);
  });
}

test.before(async () => {
  // 以前からいる人は、承認なしの設定で先に作っておき、同じDBで承認制に切り替える
  const S0 = await startServer({ SIGNUP_REQUIRES_APPROVAL: '0', SIGNUP_REQUIRES_INVITE: '0' });
  inviter = await S0.user('Inviter');
  oldUser = await S0.user('OldUser');
  const inv = await inviter.call('POST', '/api/invites', { maxUses: 10, expiresInDays: 7 });
  assert.equal(inv.status, 200, JSON.stringify(inv));
  code = inv.data.invite.code;
  const dbFile = S0.dbFile;
  await S0.stop(true);
  S = await startServer({ SIGNUP_REQUIRES_APPROVAL: '1', SIGNUP_REQUIRES_INVITE: '1', ADMIN_API_KEY: KEY }, { dbFile });
});
test.after(async () => { if (S) await S.stop(); });

test('以前からいるアカウントは、承認制にしてもそのまま使える', async () => {
  const login = await S.req('POST', '/api/auth/login', { body: { username: oldUser.username, password: oldUser.password } });
  assert.equal(login.status, 200, JSON.stringify(login));
  assert.ok(login.data.token);
  assert.ok(!login.data.pending);
  assert.equal((await S.req('GET', '/api/friends/list', { token: login.data.token })).status, 200);
  const st = await S.req('GET', '/api/auth/approval-status', { token: login.data.token });
  assert.equal(st.data.status, 'approved');
});

test('新しく登録した人は承認待ち: APIもWebSocketも使えず、招待した人の友だちにもならない。承認すると使える', async () => {
  const ip = '11.80.0.1';
  const username = email(), password = pw();
  const r = await S.req('POST', '/api/auth/register', { ip, body: { username, password, displayName: 'Waiting', realName: '中村 四郎', inviteCode: code } });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.ok(r.data.token);
  assert.equal(r.data.pending, true);

  const api = await S.req('GET', '/api/friends/list', { token: r.data.token, ip });
  assert.equal(api.status, 403);
  assert.equal(api.data.pending, true);
  assert.equal((await S.req('GET', '/api/auth/approval-status', { token: r.data.token, ip })).data.status, 'pending');
  const ws = await wsAuth(r.data.token, ip);
  assert.ok(ws.got.includes('approval_pending'), JSON.stringify(ws));
  assert.ok(!ws.got.includes('auth_ok'));
  assert.ok(!(await friendIds(inviter.token, inviter.ip)).includes(r.data.userId), '承認前なのに招待した人の友だちになっている');

  // ログインし直しても承認待ちのまま
  const login = await S.req('POST', '/api/auth/login', { ip, body: { username, password } });
  assert.equal(login.status, 200);
  assert.equal(login.data.pending, true);

  // 管理ツールの一覧に、決めるための材料が出る
  const stats = await adm('GET', '/stats');
  assert.ok(stats.data.adminApi >= 4);
  assert.ok(stats.data.pendingUsers >= 1);
  const list = await adm('GET', '/pending-users');
  assert.equal(list.status, 200);
  const row = list.data.users.find(u => u.id === r.data.userId);
  assert.ok(row, JSON.stringify(list.data).slice(0, 300));
  assert.equal(row.approval, 'pending');
  assert.equal(row.signupIp, ip);
  assert.equal(row.realName, '中村 四郎');
  assert.equal(row.username, username);
  assert.equal(row.invites[0].code, code);
  assert.equal(row.invites[0].inviter.id, inviter.userId);
  assert.ok(!list.data.users.some(u => u.id === oldUser.userId));
  const filtered = await adm('GET', '/users?filter=pending');
  assert.ok(filtered.data.users.some(u => u.id === r.data.userId));

  // 承認すると、そのままのトークンで使えて、招待した人・公式と友だちになる
  const ok = await adm('POST', `/users/${r.data.userId}/approve`);
  assert.equal(ok.status, 200, JSON.stringify(ok));
  assert.equal((await S.req('GET', '/api/auth/approval-status', { token: r.data.token, ip })).data.status, 'approved');
  assert.ok((await friendIds(r.data.token, ip)).includes(inviter.userId), '承認したのに招待した人と友だちになっていない');
  const ws2 = await wsAuth(r.data.token, ip);
  assert.ok(ws2.got.includes('auth_ok'), JSON.stringify(ws2));
  // もう承認待ちではない
  assert.equal((await adm('POST', `/users/${r.data.userId}/approve`)).status, 409);
  assert.equal((await adm('POST', `/users/${r.data.userId}/reject`)).status, 409);
  assert.ok(!(await adm('GET', '/pending-users')).data.users.some(u => u.id === r.data.userId));
});

test('拒否すると、トークンも使えず、ログイン・登録し直しもできない。接続元も止められる', async () => {
  const ip = '11.81.0.1';
  const username = email(), password = pw();
  const r = await S.req('POST', '/api/auth/register', { ip, body: { username, password, displayName: 'Stranger', realName: 'John Doe', inviteCode: code } });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal((await adm('POST', `/users/${r.data.userId}/reject`, { blockIp: 'yes' })).status, 400);
  const rej = await adm('POST', `/users/${r.data.userId}/reject`, { blockIp: true });
  assert.equal(rej.status, 200, JSON.stringify(rej));
  assert.equal(rej.data.ipBlock.cidr, ip + '/32');

  // 持っていたトークンは使えない(別の接続元から試す)
  const other = '11.81.0.2';
  assert.equal((await S.req('GET', '/api/friends/list', { token: r.data.token, ip: other })).status, 401);
  const login = await S.req('POST', '/api/auth/login', { ip: other, body: { username, password } });
  assert.equal(login.status, 403);
  assert.equal(login.data.rejected, true);
  assert.ok(!login.data.token);
  // パスワードが違う時は、拒否されたかどうかを出さない
  const wrong = await S.req('POST', '/api/auth/login', { ip: other, body: { username, password: 'wrong-password-123' } });
  assert.equal(wrong.status, 401);
  assert.ok(!wrong.data.rejected);
  // 同じメールで登録し直せない
  const again = await S.req('POST', '/api/auth/register', { ip: other, body: { username, password: pw(), displayName: 'Again', realName: 'John Doe', inviteCode: code } });
  assert.notEqual(again.status, 200);
  // 止めた接続元からは何もできない
  const fromIp = await S.req('POST', '/api/auth/register', { ip, body: { username: email(), password: pw(), displayName: 'X', realName: 'John Doe', inviteCode: code } });
  assert.equal(fromIp.status, 403);
  // 拒否した一覧に出る。あとから承認し直すこともできる
  const rl = await adm('GET', '/pending-users?status=rejected');
  assert.ok(rl.data.users.some(u => u.id === r.data.userId));
  assert.equal((await adm('POST', `/users/${r.data.userId}/approve`)).status, 200);
  const relog = await S.req('POST', '/api/auth/login', { ip: other, body: { username, password } });
  assert.equal(relog.status, 200);
  assert.ok(!relog.data.pending);

  assert.equal((await adm('POST', '/ip-blocks/remove', { ip })).status, 200);
});

test('招待コードだけで始めた人(ゲスト)も承認待ちになり、承認するとコードの持ち主と友だちになる', async () => {
  const ip = '11.82.0.1';
  const r = await S.req('POST', '/api/auth/register-invite', { ip, body: { code, displayName: 'Guesty', realName: '小林 五郎' } });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.data.pending, true);
  assert.ok(!r.data.friend);
  assert.equal((await S.req('GET', '/api/friends/list', { token: r.data.token, ip })).status, 403);
  assert.ok(!(await friendIds(inviter.token, inviter.ip)).includes(r.data.userId));
  const row = (await adm('GET', '/pending-users')).data.users.find(u => u.id === r.data.userId);
  assert.ok(row && row.guest);
  assert.equal((await adm('POST', `/users/${r.data.userId}/approve`)).status, 200);
  assert.ok((await friendIds(r.data.token, ip)).includes(inviter.userId));
});

test('承認待ちでもログアウトはできる', async () => {
  const ip = '11.83.0.1';
  const r = await S.req('POST', '/api/auth/register', { ip, body: { username: email(), password: pw(), displayName: 'Bye', realName: '加藤 六郎', inviteCode: code } });
  assert.equal(r.status, 200);
  const out = await S.req('POST', '/api/auth/logout', { token: r.data.token, ip });
  assert.equal(out.status, 200, JSON.stringify(out));
  assert.equal((await S.req('GET', '/api/auth/approval-status', { token: r.data.token, ip })).status, 401);
});
