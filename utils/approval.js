// utils/approval.js
// 新しいアカウントの承認制。
// 登録した直後のアカウントは users.approval = 'pending' になり、管理者(管理ツール)が承認するまで
// API も WebSocket も使えない(utils/authMiddleware.js と ws/wsServer.js が弾く)。
// 以前からいるアカウントは approval が NULL(=承認済み)なので、何も変わらない。
// 環境変数 SIGNUP_REQUIRES_APPROVAL=0 の時だけ、承認なしですぐ使える(以前の動き)。
const db = require('../db/db');

function required() { return process.env.SIGNUP_REQUIRES_APPROVAL !== '0'; }

// 登録した時に入れる値
function initialState() { return required() ? 'pending' : null; }

const PENDING_BODY = {
  error: '登録を受け付けました。管理者が承認するまでお待ちください',
  pending: true,
};
const REJECTED_BODY = {
  error: 'この登録は承認されませんでした',
  rejected: true,
};

async function stateOf(userId) {
  const row = await db.get('SELECT approval FROM users WHERE id = ?', [userId]);
  return row ? (row.approval || null) : null;
}

// 承認された時に、承認待ちの間は止めていた「友だちになる」処理を行う
async function onApproved(userId) {
  await require('./officialFriend').befriendOfficial(userId);
  await require('./inviteCore').befriendInviters(userId);
}

// 承認待ちの人が出た事を運営に知らせる(失敗しても登録は止めない)
async function notifyPending(userId) {
  try {
    const u = await db.get('SELECT display_name, real_name FROM users WHERE id = ?', [userId]);
    if (!u) return;
    const inv = await db.get(
      `SELECT o.display_name AS owner_name FROM invite_redemptions r
         JOIN invite_codes c ON c.code = r.code JOIN users o ON o.id = c.owner_id
        WHERE r.user_id = ? ORDER BY r.redeemed_ms LIMIT 1`,
      [userId]
    );
    await require('./adminNotify').notifyAdminsOfSignup({
      displayName: u.display_name, realName: u.real_name, inviterName: inv ? inv.owner_name : null,
    });
  } catch (e) { console.error('[approval] notify failed:', e.message); }
}

module.exports = { required, initialState, stateOf, onApproved, notifyPending, PENDING_BODY, REJECTED_BODY };
