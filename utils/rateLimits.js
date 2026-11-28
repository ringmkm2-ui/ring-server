// utils/rateLimits.js
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;
const jwt = require('jsonwebtoken');

// ログイン済みの操作は「人ごと」に数える。以前はIPごとだったので、学校や家の同じWi-Fiから
// 何十人も使うと、全員分がまとめて数えられてすぐ「多すぎます」になった。
// トークンが無い・正しくない時だけIPで数える(署名は確かめるので、偽のIDで回避はできない)
function userOrIpKey(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) {
    try {
      const { JWT_SECRET } = require('./jwtSecret');
      const p = jwt.verify(h.slice(7), JWT_SECRET, { algorithms: ['HS256'] });
      if (p && p.userId) return 'u:' + p.userId;
    } catch (_) {}
  }
  return 'ip:' + ipKeyGenerator(req.ip || ''); // IPv6はアドレスを変えて回避できないよう /56 単位でまとめる
}
const perUser = { keyGenerator: userOrIpKey, validate: { keyGeneratorIpFallback: false } };
// API全体の回数は「端末(ログイン)ごと」に数える。人ごとだと、PC・スマホ・デスクトップ版を同時に開いた人が
// 合わせて1分120回を超え、グループ鍵の取得などが「多すぎます」で失敗していた
function deviceOrIpKey(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) {
    try {
      const { JWT_SECRET } = require('./jwtSecret');
      const p = jwt.verify(h.slice(7), JWT_SECRET, { algorithms: ['HS256'] });
      if (p && p.userId) return 'u:' + p.userId + ':' + (p.sid || '');
    } catch (_) {}
  }
  return 'ip:' + ipKeyGenerator(req.ip || ''); // IPv6はアドレスを変えて回避できないよう /56 単位でまとめる
}

// ログイン・Google認証・認証コード系: IP単位のブルートフォース/クレデンシャルスタッフィング対策。15分に30回まで。
// 特定アカウントへの総当たりは、アカウント単位のロック(連続8回失敗で15分)が別に止める。
// 10回だと、同じWi-Fi(学校・家族)から複数人がログインするだけで弾かれるため緩めた。
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // 同じWi-Fiから大勢がログインしても止まらない程度に。総当たりはアカウントごとのロックで防いでいる
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'ログイン試行が多すぎます。しばらくしてから再度お試しください。' },
});

// 新規登録: スパムアカウント大量作成を抑制。1時間に5回まで。
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  // 教室など同じWi-Fiからみんなで登録できるように(以前は1時間に5人まで)
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '登録試行が多すぎます。しばらくしてから再度お試しください。' },
});

// 招待コードでの新規登録: コードの総当たり対策。失敗(400以上)だけを数えるので、
// 教室など同じWi-Fiから大勢が正しいコードで登録しても止まらない。IP単位で15分に20回の失敗まで
const inviteSignupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '試行が多すぎます。しばらくしてからお試しください' },
});

// API全体: 1分240req（端末ごと）。トークを開くたびに履歴・鍵・状態などで8〜10回呼ぶので、
// 以前の120回だとトークを次々に切り替えただけで「多すぎます」になりえた。スクリプトの連打は今でも止まる
const apiLimiter = rateLimit({
  keyGenerator: deviceOrIpKey, validate: { keyGeneratorIpFallback: false },
  windowMs: 60 * 1000,
  max: 240,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'リクエストが多すぎます。しばらくしてから再度お試しください。' },
  skip: (req) => req.path === '/health',
});

// メッセージ送信: DoS・スパム対策。1分に30件まで。
// 通常会話で1分に30件は十分すぎる余裕がある。
const messageSendLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'メッセージ送信が多すぎます。しばらくしてからお試しください。' },
});

// メディア・ファイルアップロード: 重い処理のため厳しめ。1分に10件まで。
const mediaUploadLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'アップロードが多すぎます。しばらくしてからお試しください。' },
});

// プリキー補充: X3DH鍵配布。1時間に20回まで（通常は補充頻度が低い）。
const prekeyLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'リクエストが多すぎます。' },
});

// 友達検索: 1分に20回まで（連打スクレイピング防止）。
const searchLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '検索が多すぎます。しばらくしてからお試しください。' },
});

// リンクのプレビュー: サーバーが外のURLを取りに行く重い処理なので、1人1分に30回まで。
const linkPreviewLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'リンクのプレビューが多すぎます。しばらくしてからお試しください。' },
});

// プレビュー画像の中継: 画像は1枚ずつ別リクエストなので、プレビュー本体とは別枠で1人1分に60回まで。
const linkPreviewImageLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'リンクのプレビューが多すぎます。しばらくしてからお試しください。' },
});

// ゲストのメール・パスワード設定: 人ごとに15分で20回まで(コードの当てずっぽうと、メールの連打を止める)。
// 1日あたりの送信数・失敗数は routes/auth.js でDBに数えている
const guestUpgradeLimiter = rateLimit({
  ...perUser,
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '試行が多すぎます。しばらくしてからお試しください' },
});

// パスワード変更・退会(現在のパスワードの照合が走る): 人ごとに15分で20回まで。
// トークンを持っているだけの人が、ここを使ってパスワードを当てに来る・bcryptを回し続けるのを止める。
// 間違いの回数は routes/auth.js でDBに数えている
const passwordActionLimiter = rateLimit({
  ...perUser,
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '試行が多すぎます。しばらくしてからお試しください' },
});

// トークリストの操作(ピン留め・ミュート・非表示・トーク削除): 人ごとに1分に60回まで。
// 人の手で押す操作なので十分に余裕がある。連打でDBを書き換え続けるのを止める
const chatPrefsLimiter = rateLimit({
  ...perUser,
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '操作が多すぎます。しばらくしてからお試しください。' },
});

module.exports = {
  chatPrefsLimiter,
  passwordActionLimiter,
  guestUpgradeLimiter,
  linkPreviewImageLimiter,
  inviteSignupLimiter,
  perUser,
  linkPreviewLimiter,
  loginLimiter,
  registerLimiter,
  apiLimiter,
  messageSendLimiter,
  mediaUploadLimiter,
  prekeyLimiter,
  searchLimiter,
};
