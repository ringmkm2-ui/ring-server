// utils/adminNotify.js
// バグ報告・ユーザー通報が届いた時に、運営(Ring)のスマホ(APK)とブラウザへ通知を飛ばす。
// 送り先は環境変数 ADMIN_NOTIFY で指定する(カンマ区切りで、Bro Chatのメールアドレス か IDコード U...)。
// 未設定なら公式アカウント(UMTUK9D)へ送る。
const db = require('../db/db');

// 運営は公式アカウント(UMTUK9D)だけ。以前は個人のメールアドレスも入っていて、
// そのメールでログインした個人アカウントにも運営用の項目が出ていた
const DEFAULT_ADMINS = 'UMTUK9D';
const DEFAULT_STAFF = 'UMTUK9D';

// 運営アカウントを探す。
// - IDコード(U...)は user_id とだけ照らし合わせる(サーバーが振る番号なので、他人が同じ物を名乗れない)
// - メールアドレスは、メールの持ち主だと確認済みのアカウント(メール認証済み or Googleログイン)だけ
// 以前はどちらも username とも照らし合わせていたので、メール認証が無い環境では
// 「UMTUK9D」というユーザー名で登録するだけで運営になれてしまった
async function adminUserIds(envName = 'ADMIN_NOTIFY', fallback = DEFAULT_ADMINS) {
  const list = String(process.env[envName] || fallback)
    .split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
  const codes = list.filter(s => !s.includes('@')).map(s => s.toUpperCase());
  const emails = list.filter(s => s.includes('@')).map(s => s.toLowerCase());
  const ids = [];
  if (codes.length) {
    const rows = await db.all(
      `SELECT id FROM users WHERE user_id IN (${codes.map(() => '?').join(',')}) AND substr(username, 1, 8) != 'deleted_'`,
      codes
    );
    rows.forEach(r => ids.push(r.id));
  }
  if (emails.length) {
    const rows = await db.all(
      `SELECT id FROM users WHERE LOWER(username) IN (${emails.map(() => '?').join(',')})
         AND substr(username, 1, 8) != 'deleted_'
         AND (email_verified_at IS NOT NULL OR password_hash = '')`,
      emails
    );
    rows.forEach(r => ids.push(r.id));
  }
  return [...new Set(ids)];
}

const CATEGORY_JA = { spam: 'スパム', harassment: '嫌がらせ', impersonation: 'なりすまし', inappropriate: '不適切', other: 'その他' };

// report: { kind: 'bug'|'user', message, category?, reporterName, targetName? }
async function notifyAdminsOfReport(report) {
  let ids;
  try { ids = await adminUserIds(); } catch (e) { console.error('[adminNotify] lookup failed:', e.message); return; }
  if (!ids.length) { console.warn('[adminNotify] 通知先の運営アカウントが見つかりません(ADMIN_NOTIFY を確認)'); return; }

  const title = report.kind === 'bug' ? 'バグ報告が届きました' : '通報が届きました';
  const who = String(report.reporterName || 'ユーザー').slice(0, 30);
  const msg = String(report.message || '').replace(/\s+/g, ' ').slice(0, 80);
  const body = report.kind === 'bug'
    ? `${who}: ${msg}`
    : `${who} → ${String(report.targetName || '不明').slice(0, 30)}(${CATEGORY_JA[report.category] || 'その他'}): ${msg}`;

  for (const uid of ids) {
    // APK(FCM)。今のアプリのままで出せるよう、メッセージ通知の形で送る(送った人の欄は空=タップでアプリが開く)
    try {
      require('./fcm').sendMessageNotification(uid, 'Bro Chat ' + title, body, 'system', { senderId: '', chatId: 'reports' })
        .catch(e => console.error('[adminNotify] fcm:', e.message));
    } catch (e) {}
    // ブラウザ / デスクトップ(Web Push)
    try {
      require('./webPush').sendPushToUser(uid, { type: 'admin_report', title, body }, { ttl: 24 * 3600 })
        .catch(e => console.error('[adminNotify] push:', e.message));
    } catch (e) {}
  }
}

// 新しいアカウントが承認待ちになった時。管理ツールの「承認待ち」で承認・拒否する
// x: { displayName, realName, inviterName }
async function notifyAdminsOfSignup(x) {
  let ids;
  try { ids = await adminUserIds(); } catch (e) { console.error('[adminNotify] lookup failed:', e.message); return; }
  if (!ids.length) return;
  const title = '新しいアカウントが承認待ちです';
  const name = String(x.displayName || '名前なし').slice(0, 30);
  const real = x.realName ? '(' + String(x.realName).slice(0, 30) + ')' : '';
  const body = `${name}${real} ` + (x.inviterName ? `招待: ${String(x.inviterName).slice(0, 30)}` : '招待なし') + ' / 管理ツールで承認してください';
  for (const uid of ids) {
    try {
      require('./fcm').sendMessageNotification(uid, 'Bro Chat ' + title, body, 'system', { senderId: '', chatId: 'reports' })
        .catch(e => console.error('[adminNotify] fcm:', e.message));
    } catch (e) {}
    try {
      require('./webPush').sendPushToUser(uid, { type: 'admin_report', title, body }, { ttl: 24 * 3600 })
        .catch(e => console.error('[adminNotify] push:', e.message));
    } catch (e) {}
  }
}

module.exports = { adminUserIds, notifyAdminsOfReport, notifyAdminsOfSignup, DEFAULT_STAFF, DEFAULT_ADMINS };
