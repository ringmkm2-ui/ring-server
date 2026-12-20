// utils/authMiddleware.js
// -----------------------------------------------------------------------
// JWT認証ロジックの単一の実装。
//
// 以前は auth.js / friends.js / messages.js / push.js がそれぞれ個別に
// ほぼ同じ内容の認証ミドルウェア(またはverifyToken関数)を持っていた
// (JWT_SECRETのハードコード値が4箇所に重複していたのと同じ構造の問題)。
// この重複は、後からセキュリティ強化(今回のトークン失効チェック等)を
// 加える際に一部のファイルだけ直し忘れる事故につながるため、
// 1箇所にまとめてrequireし合う形に統一する。
//
// トークン失効の仕組み:
// JWTはステートレスな性質上、発行後は署名が正しい限りサーバー側で
// 個別に無効化できない。これは「端末を盗まれた」「XSS等でトークンが
// 漏洩した疑いがある」といった場合に、パスワード変更を待たずして
// 即座に既存の全セッションを失効させる手段が無いことを意味する。
// そこで users.token_revoked_at に「このタイムスタンプより前に発行された
// トークンは無効」という基準時刻を持たせ、検証のたびにJWTのiat(発行時刻)と
// 比較する。これにより「全端末からサインアウト」が実現できる。
const jwt = require('jsonwebtoken');
const db = require('../db/db');
const { JWT_SECRET } = require('./jwtSecret');
const { touchSession } = require('./sessions');

// トークン失効チェック込みの検証。有効なら { userId, username, ... } を返し、
// 無効(署名不正・期限切れ・失効済み)なら null を返す。
async function verifyTokenWithRevocation(token) {
  let payload;
  try {
    // algorithms を明示的に HS256 のみに限定する。
    // 指定しない場合ライブラリのデフォルト挙動に依存することになり、
    // "alg":"none" を許容する設定や実装の取り違えを機械的に防げなくなるため、
    // 攻撃者がヘッダーを書き換えて署名検証をバイパスする"alg:none"攻撃への
    // 防御として明示指定しておく。
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch (e) {
    return null;
  }

  if (!payload || !payload.userId) return null;

  // ユーザー行とセッション行を1回のクエリで引く(リクエストごとに走るので往復を増やさない)。
  // sid付きのトークンは user_sessions に有効な行が無ければ無効(端末単位のサインアウト)。
  // sid無しの古いトークンは従来どおり token_revoked_at だけで判定する。
  const user = await db.get(
    `SELECT u.token_revoked_at AS token_revoked_at, u.banned_until AS banned_until, u.approval AS approval, s.id AS s_id, s.revoked_at AS s_revoked_at
       FROM users u LEFT JOIN user_sessions s ON s.id = ? AND s.user_id = u.id
      WHERE u.id = ?`,
    [payload.sid || '', payload.userId]
  );
  if (!user) return null; // ユーザーが削除されている等
  if (payload.sid) {
    if (!user.s_id || user.s_revoked_at) return null;
    touchSession(payload.sid);
  }

  // sid付きトークンの有効/無効は user_sessions で決まる(全端末サインアウト・パスワード変更は
  // 全セッションを失効させる)。ここで token_revoked_at と比べると、失効の直後に発行した
  // 新しいトークン(パスワード変更直後に返すものなど)が同じ秒のiatのせいで弾かれてしまう。
  if (!payload.sid && user.token_revoked_at) {
    const revokedAtMs = new Date(user.token_revoked_at).getTime();
    const issuedAtMs = (payload.iat || 0) * 1000;
    // JWTのiatとDBのタイムスタンプはどちらも秒単位の精度しかないため、
    // 「同じ秒内に発行と失効が起きた」場合、厳密な未満(<)判定だと
    // 失効漏れが起きうる(実際に発生を確認したレースコンディション)。
    // セキュリティ機能としては「疑わしきは失効させる」方が安全なため、
    // 以下(<=)判定にして同一秒のトークンも失効対象に含める。
    if (issuedAtMs <= revokedAtMs) {
      return null; // 失効時刻以前に発行されたトークンは無効
    }
  }

  // 承認を断ったアカウントのトークンは使えない(断った時にセッションも失効させている)
  if (user.approval === 'rejected') return null;
  // 承認待ち: トークンは本物だが、承認されるまで使えるAPIを絞る(下の verifyToken と ws/wsServer.js)
  if (user.approval === 'pending') payload.pendingApproval = true;

  const bu = Number(user.banned_until) || 0;
  if (bu > Date.now()) payload.bannedUntil = bu;
  return payload;
}

// 利用停止中でも使える物(ログアウトだけ)
const BAN_ALLOWED = /^\/api\/(auth\/logout|moderation\/unban-self)\b/;
// 承認待ちでも使える物(ログアウトと、承認されたか確かめるだけ)
const PENDING_ALLOWED = /^\/api\/auth\/(logout|approval-status)(\/?$|\?)/;

// Express用ミドルウェア。req.user (payload全体) と req.userId (互換性のため)
// の両方を設定する。既存コードには req.user.userId を使う箇所と
// req.userId を直接使う箇所が混在しているため、両方満たしておく。
function verifyToken(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: '認証トークンがありません' });
  }
  const token = header.slice(7);

  verifyTokenWithRevocation(token).then(payload => {
    if (!payload) {
      return res.status(401).json({ error: 'トークンが無効です' });
    }
    if (payload.bannedUntil && !BAN_ALLOWED.test(req.originalUrl || '')) {
      return res.status(403).json({ error: '利用停止中です', banned: true, bannedUntil: payload.bannedUntil });
    }
    if (payload.pendingApproval && !PENDING_ALLOWED.test(req.originalUrl || '')) {
      return res.status(403).json(require('./approval').PENDING_BODY);
    }
    req.user = payload;
    req.userId = payload.userId;
    next();
  }).catch(err => {
    // ここに来るのはDBの一時的な不調(接続待ちのタイムアウトなど)であって、トークンが悪いわけではない。
    // 401で「トークンが無効です」を返すと、アプリが「ログアウトされた」と判断して
    // 端末のデータを消してログイン画面へ飛ばす(トーク画面を高速に切り替えるとDBの接続が詰まって起きた)。
    // なので503を返して、アプリには「あとでもう一度」とだけ伝える。
    console.error('[auth] verifyToken error:', err.message);
    res.set('Retry-After', '2');
    res.status(503).json({ error: 'サーバーが混み合っています。少し待ってからもう一度お試しください' });
  });
}

module.exports = { verifyToken, verifyTokenWithRevocation };
