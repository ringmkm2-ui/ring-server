// コミュニティの管理者が、メンバーを外す・出入り禁止にする・招待コードを作り直すことができること
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

test('オーナーはメンバーを外せて、出入り禁止の人は入り直せない。招待コードを作り直すと古いコードは使えない', async () => {
  const S = await startServer();
  try {
    const owner = await S.user('CmO'); const m1 = await S.user('CmM'); const m2 = await S.user('CmN');
    const c = await owner.call('POST', '/api/communities', { name: '管理テスト' });
    assert.equal(c.status, 200, JSON.stringify(c.data));
    const id = c.data.community.id, code = c.data.community.inviteCode;
    for (const u of [m1, m2]) assert.equal((await u.call('POST', '/api/communities/join', { inviteCode: code })).status, 200);

    // ふつうのメンバーは、人を外すことも、招待コードを変えることもできない
    assert.equal((await m1.call('POST', `/api/communities/${id}/members/${m2.userId}/remove`, {})).status, 403);
    assert.equal((await m1.call('POST', `/api/communities/${id}/invite/rotate`, {})).status, 403);
    assert.equal((await m1.call('GET', `/api/communities/${id}/bans`)).status, 403);
    // オーナーは外せない
    assert.equal((await owner.call('POST', `/api/communities/${id}/members/${owner.userId}/remove`, {})).status, 400);

    // 外すだけなら、同じコードで入り直せる
    const r1 = await owner.call('POST', `/api/communities/${id}/members/${m1.userId}/remove`, {});
    assert.equal(r1.status, 200); assert.equal(r1.data.removed, true); assert.equal(r1.data.rekeyNeeded, true);
    assert.equal((await m1.call('GET', `/api/communities/${id}`)).status, 403);
    const ks = await owner.call('GET', `/api/communities/${id}/key-status`);
    assert.equal(ks.status, 200);
    assert.equal((await m1.call('POST', '/api/communities/join', { inviteCode: code })).status, 200);

    // 出入り禁止にすると、コードがあっても入れない(無効なコードと同じ応答)
    const r2 = await owner.call('POST', `/api/communities/${id}/members/${m2.userId}/remove`, { ban: true });
    assert.equal(r2.status, 200); assert.equal(r2.data.banned, true);
    const j = await m2.call('POST', '/api/communities/join', { inviteCode: code });
    assert.equal(j.status, 404);
    const bans = await owner.call('GET', `/api/communities/${id}/bans`);
    assert.deepEqual(bans.data.bans.map(b => b.id), [m2.userId]);
    // 解除すれば入れる
    assert.equal((await owner.call('POST', `/api/communities/${id}/bans/${m2.userId}/remove`, {})).status, 200);
    assert.equal((await m2.call('POST', '/api/communities/join', { inviteCode: code })).status, 200);

    // 招待コードを作り直すと、古いコードは使えない
    const rot = await owner.call('POST', `/api/communities/${id}/invite/rotate`, {});
    assert.equal(rot.status, 200); assert.notEqual(rot.data.inviteCode, code);
    const m3 = await S.user('CmP');
    assert.equal((await m3.call('POST', '/api/communities/join', { inviteCode: code })).status, 404);
    assert.equal((await m3.call('POST', '/api/communities/join', { inviteCode: rot.data.inviteCode })).status, 200);

    // 他のコミュニティの管理者は、このコミュニティの人を外せない
    const other = await m3.call('POST', '/api/communities', { name: '別' });
    assert.equal(other.status, 200);
    assert.equal((await m3.call('POST', `/api/communities/${id}/members/${m1.userId}/remove`, {})).status, 403);
    // コミュニティを消すと、出入り禁止の記録も消える(エラーにならない)
    await owner.call('POST', `/api/communities/${id}/members/${m1.userId}/remove`, { ban: true });
    assert.equal((await owner.call('POST', `/api/communities/${id}/delete`, {})).status, 200);
  } finally { await S.stop(); }
});
