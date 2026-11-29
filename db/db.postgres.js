// db.postgres.js
// -----------------------------------------------------------------------
// Railway (本番) 用 PostgreSQL 実装。
// routes/ 側は db.sqlite.js と全く同じ呼び方 (run/get/all で `?` プレースホルダ)
// を使えるように、内部で `?` を `$1,$2,...` に変換してから pg に渡している。
// -----------------------------------------------------------------------
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

// 同じ箱に置いたPostgresはSSLを使わない。
// 以前は接続URLに 'localhost' という文字が入っているかだけを見ていたため、
// 127.0.0.1 や ::1、UNIXソケットで書くと「The server does not support SSL connections」で
// 起動できなかった。DBを自分のサーバーに同居させる時(Oracle/VPS)に必ず踏む。
// 外のDB(Neon等)は今まで通りSSLで繋ぐ。明示的に切りたい時は ?sslmode=disable を付ける。
function localConnection(url) {
  if (!url) return false;
  if (/[?&]sslmode=disable(&|$)/.test(url)) return true;
  // host=/var/run/postgresql のようなUNIXソケット指定(エンコード済みも見る)
  if (/[?&]host=(%2[Ff]|\/)/.test(url)) return true;
  let host;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch (e) {
    return /localhost|127\.0\.0\.1/.test(url);
  }
  if (!host) return true; // ホスト無し = ソケット接続
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: localConnection(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
  // 使っていない接続は早めに閉じる。Neonは「接続が無い状態が続く」と自動で眠って課金が止まるので、
  // 繋ぎっぱなしだと誰も使っていない時間もコンピュート時間を食う(無料枠は1か月100 CU時間)
  idleTimeoutMillis: 10000,
  max: 20,
  statement_timeout: 30000,
  // keepAliveは付けない。すぐ閉じる前提なので要らず、付けるとDBを起こし続ける側に働く
});
// 待機中の接続がDBの再起動やネットワーク断で壊れた時に 'error' が出る。受け皿が無いとプロセスごと落ちる。
// 壊れた接続はpgが捨てて次から作り直すので、ログだけ残す
pool.on('error', (err) => {
  console.error('[db] idle client error:', err && err.message);
});

// `?` を `$1, $2, ...` に変換 (SQLite版と同じクエリ文字列を使い回すため)
function toPgQuery(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function initDB() {
  const schemaPath = path.join(__dirname, 'schema.postgres.sql');
  const schema = fs.readFileSync(schemaPath, 'utf-8');
  await pool.query(schema);

  // よく引く列の索引(後から増えたテーブル分)。無いと人やメッセージが増えるほど全件を読みに行く
  for (const sql of [
    'CREATE INDEX IF NOT EXISTS idx_friendships_b ON friendships(user_b_id)',
    'CREATE INDEX IF NOT EXISTS idx_gkd_group_user ON group_key_distributions(group_id, user_id, key_version)',
    'CREATE INDEX IF NOT EXISTS idx_otk_user ON one_time_prekeys(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id)',
    // 履歴・未読・グループ一覧の主経路
    'CREATE INDEX IF NOT EXISTS idx_messages_pair_time ON messages(sender_id, recipient_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_messages_recipient_time ON messages(recipient_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_group_messages_group_time ON group_messages(group_id, created_at DESC)',
  ]) {
    try { await pool.query(sql); } catch (e) { console.log('[db] index skip:', e.message); }
  }

  // マイグレーション: 既存のusersテーブルにpublic_keyカラムがなければ追加
  try {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS public_key TEXT');
  } catch (e) {
    console.log('[db] public_key migration skip:', e.message);
  }

  // マイグレーション: 全端末サインアウト機能用のtoken_revoked_atカラム。
  // このタイムスタンプより前に発行された(iatが古い)JWTは、たとえ署名が正しくても
  // 無効として扱う。トークン漏洩が疑われた際に、パスワード変更を待たずして
  // 即座に既存の全セッションを失効させられるようにするための仕組み。
  try {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_revoked_at TIMESTAMP');
  } catch (e) {
    console.log('[db] token_revoked_at migration skip:', e.message);
  }

  // マイグレーション: メール認証と2段階認証(TOTP)。
  // email_verify_required: この機能の導入後に登録したアカウントだけtrue。
  //   既存アカウントは未認証でもログインを止めない(全員が突然ログインできなくなるのを避ける)。
  // totp_last_step: 最後に受理したTOTPのステップ番号。同じコードの再利用(リプレイ)を弾く。
  // backup_codes: 予備コードのSHA-256ハッシュ配列(JSON)。使ったものは配列から消す。
  try {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP');
    // 禁止語による利用停止: 解除時刻(ms)と理由
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_until BIGINT');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verify_required BOOLEAN DEFAULT false');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN DEFAULT false');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT DEFAULT 0');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS backup_codes TEXT');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS real_name TEXT'); // 本名(本人と運営だけが見る)
    await pool.query('ALTER TABLE key_backups ADD COLUMN IF NOT EXISTS strong BOOLEAN DEFAULT false').catch(() => {}); // 今の基準のパスフレーズで預けたか
    // パスワード総当たり対策(アカウント単位): 連続失敗回数とロック解除時刻(ms)
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_count INTEGER DEFAULT 0');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until BIGINT DEFAULT 0');
    // 端末ごとのログインセッション(JWTのsidと対応)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        device TEXT,
        ip TEXT,
        created_at TIMESTAMP DEFAULT now(),
        last_seen_at TIMESTAMP DEFAULT now(),
        revoked_at TIMESTAMP,
        revoked_reason TEXT
      )
    `);
    await pool.query('ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS revoked_reason TEXT');
    // 端末の秘密鍵を見せたセッションか(utils/deviceKeys.js)。NULL はこの仕組みより前のセッション
    await pool.query('ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS key_proven INTEGER');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)');
    // 端末をまたいで同じになるユーザー設定(プライバシー・通話・セキュリティ)。
    // 中身はJSON1本。キーの増減でマイグレーションが要らないようにしている。
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT PRIMARY KEY,
        data TEXT NOT NULL DEFAULT '{}',
        updated_at TIMESTAMP DEFAULT now()
      )
    `);
    // トークリストの操作(ピン留め・ミュート・非表示・自分だけトーク削除)をチャットごとに持つ。
    // kind は 'dm'(peer_id は相手のユーザーID)か 'group'(peer_id はグループID)。
    // 時刻は epoch ミリ秒(PG/SQLiteで日時の扱いが違うため、user_settings と違って数値にしている)。
    // cleared_at より前のメッセージは、その人にだけ見えなくなる(0 = 消していない)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_prefs (
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        pinned_at BIGINT,
        muted BOOLEAN NOT NULL DEFAULT false,
        hidden_at BIGINT,
        cleared_at BIGINT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (user_id, kind, peer_id)
      )
    `);
    // 友だち招待コード。1人が複数作れて、1つのコードを複数人が使える(人数・期限は作る時に決める)。
    // 期限は epoch ミリ秒で持つ(PG/SQLiteで日時の扱いが違うため、数値にしておく)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invite_codes (
        code TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id),
        max_uses INTEGER,
        uses INTEGER NOT NULL DEFAULT 0,
        expires_ms BIGINT,
        created_ms BIGINT NOT NULL
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_invite_codes_owner ON invite_codes(owner_id)');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invite_redemptions (
        code TEXT NOT NULL REFERENCES invite_codes(code) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        redeemed_ms BIGINT NOT NULL,
        PRIMARY KEY (code, user_id)
      )
    `);
    // 招待コードで始めたゲストが、あとからメール+パスワードを付ける途中の状態(メールの持ち主だと確かめるコードを待っている間)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS guest_upgrades (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_ms BIGINT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_sent_ms BIGINT NOT NULL DEFAULT 0
      )
    `);
    // 古いDBで joined_at が無い場合に備える(無ければ足すだけ。既存の行は空のまま=今まで通り全部見える)
    await pool.query('ALTER TABLE group_members ADD COLUMN IF NOT EXISTS joined_at TIMESTAMP');
    await pool.query('ALTER TABLE group_members ALTER COLUMN joined_at SET DEFAULT now()');
    // グループの未読数のため、最後にそのグループを開いた時刻(既読の送信設定とは別。既読を切っていても未読は消える)
    await pool.query('ALTER TABLE group_members ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMP');
    // アプリ全体の設定値(Googleドライブの接続など。1キー1行)
    await pool.query('CREATE TABLE IF NOT EXISTS app_kv (k TEXT PRIMARY KEY, v TEXT)');
    // Googleドライブに置いたメディア(暗号化済み)。誰がどの会話に置いたか(読む・消す権限の確認用)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS drive_files (
        file_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        size BIGINT,
        created_at TIMESTAMP DEFAULT now()
      )
    `);
    // グループのリアクション(以前は押した人の画面に出るだけで、保存も相手への通知もしていなかった)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS group_message_reactions (
        message_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (message_id, user_id, emoji)
      )
    `);
    // ブロック(blocker_id が blocked_id をブロック)。相手には知らせない
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id TEXT NOT NULL,
        blocked_id TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (blocker_id, blocked_id)
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_id)');
    // ブロックされている相手から届いた個人メッセージ。送った側には普通に見えるが、
    // ブロックした側には一切届かない(LINEと同じ。ブロックされたことを相手に気づかせない)
    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS hidden_for_recipient BOOLEAN DEFAULT false');
    // E2E鍵のバックアップ(パスフレーズで端末側が暗号化した塊。サーバーは中身を読めない)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS key_backups (
        user_id TEXT PRIMARY KEY,
        blob TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT now()
      )
    `);
    // 端末ごとの公開鍵(PCとスマホの両方で読めるように。utils/deviceKeys.js)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_pubkeys (
        user_id TEXT NOT NULL,
        public_key TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        last_seen_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, public_key)
      )
    `);
    // 個人チャットのラチェット(e5)用。端末ごとのプリキー。秘密鍵は端末にだけある
    await pool.query(`
      CREATE TABLE IF NOT EXISTS device_prekeys (
        user_id TEXT NOT NULL,
        device_key TEXT NOT NULL,
        spk_id BIGINT NOT NULL,
        spk_pub TEXT NOT NULL,
        spk_sig TEXT NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, device_key)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS device_otks (
        user_id TEXT NOT NULL,
        device_key TEXT NOT NULL,
        otk_id BIGINT NOT NULL,
        pub TEXT NOT NULL,
        PRIMARY KEY (device_key, otk_id)
      )
    `);
    // 端末の承認: 既存の鍵はそのまま active。新しい端末は pending から始まる(utils/deviceKeys.js)
    await pool.query(`ALTER TABLE user_pubkeys ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'`);
    await pool.query(`ALTER TABLE user_pubkeys ADD COLUMN IF NOT EXISTS approve_after BIGINT`);
    await pool.query(`ALTER TABLE user_pubkeys ADD COLUMN IF NOT EXISTS pending_sid TEXT`);
    // パスワード再設定コード(メール認証コードとは別テーブル。同時に進行しても干渉しない)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS password_resets (
        username TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires_ms BIGINT NOT NULL,
        attempts INTEGER DEFAULT 0,
        last_sent_ms BIGINT DEFAULT 0
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS email_codes (
        username TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires_ms BIGINT NOT NULL,
        attempts INTEGER DEFAULT 0,
        last_sent_ms BIGINT DEFAULT 0
      )
    `);
    // コードの外れ回数(アカウントごと24時間)。メモリだと再起動で消えて総当たりの上限が効かなくなるのでDBに置く
    await pool.query(`
      CREATE TABLE IF NOT EXISTS auth_misses (
        key TEXT PRIMARY KEY,
        n INTEGER NOT NULL DEFAULT 0,
        since_ms BIGINT NOT NULL
      )
    `);
    // 招待コードの持ち主が友だちから外した相手(コードで黙って戻れないように)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invite_removals (
        owner_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        removed_ms BIGINT NOT NULL,
        PRIMARY KEY (owner_id, user_id)
      )
    `);
    // 字幕(Deepgram)を人ごと・日ごとに使った秒数。再起動で消えないようにDBに置く
    await pool.query(`
      CREATE TABLE IF NOT EXISTS call_assist_usage (
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        seconds INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, day)
      )
    `);
  } catch (e) {
    console.log('[db] email verify / totp migration skip:', e.message);
  }

  // マイグレーション: 既存のmessagesテーブルにencryptedカラムがなければ追加
  try {
    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS encrypted BOOLEAN DEFAULT false');
  } catch (e) {
    console.log('[db] encrypted migration skip:', e.message);
  }

  // 消えるメッセージ(会話ごとのタイマー)。expires_at を過ぎた行は履歴・未読から外れ、定期掃除で消える。
  // conversation_ttl の conv_key は、1対1なら 'dm:<小さいID>:<大きいID>'、グループなら 'g:<groupId>'
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS conversation_ttl (
        conv_key TEXT PRIMARY KEY,
        ttl_seconds INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT,
        updated_at TIMESTAMP DEFAULT now()
      )
    `);
    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP');
    await pool.query('ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP');
    // 掃除は「期限があるものだけ」を見ればよいので部分索引にする(大半の行は NULL)
    await pool.query('CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_group_messages_expires ON group_messages(expires_at) WHERE expires_at IS NOT NULL');
  } catch (e) {
    console.log('[db] disappearing messages migration skip:', e.message);
  }

  // グループの返信(どのメッセージへの返信か)。消された時に困らないよう外部キーは付けない
  try {
    await pool.query('ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS replied_to_id TEXT');
  } catch (e) {
    console.log('[db] group replied_to_id migration skip:', e.message);
  }

  // マイグレーション: 既存のmessagesテーブルにreplied_to_idカラムがなければ追加（リプライ機能）
  try {
    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS replied_to_id TEXT REFERENCES messages(id)');
  } catch (e) {
    console.log('[db] replied_to_id migration skip:', e.message);
  }

  // マイグレーション: identity_keysにsigning_pubkey(Ed25519署名検証鍵)を追加。
  // これが無いとsigned_prekey_sigの検証が一切できず、X3DH鍵交換がMITM攻撃に
  // 対して無防備になる(なりすましのsigned prekeyを検知できない)。
  try {
    await pool.query('ALTER TABLE identity_keys ADD COLUMN IF NOT EXISTS signing_pubkey TEXT');
  } catch (e) {
    console.log('[db] signing_pubkey migration skip:', e.message);
  }

  // マイグレーション: push_subscriptionsテーブル（CREATE TABLE IF NOT EXISTSでschema.sqlから作成されるが念のため明示）
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now()
      )
    `);
  } catch (e) {
    console.log('[db] push_subscriptions migration skip:', e.message);
  }

  // マイグレーション: Call Assist機能(通話メモ・要約)用テーブル。
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS call_notes (
        id TEXT PRIMARY KEY,
        call_id TEXT NOT NULL,
        owner_id TEXT NOT NULL REFERENCES users(id),
        other_id TEXT REFERENCES users(id),
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now(),
        updated_at TIMESTAMP DEFAULT now(),
        UNIQUE(call_id, owner_id)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS call_summaries (
        id TEXT PRIMARY KEY,
        call_id TEXT NOT NULL,
        owner_id TEXT NOT NULL REFERENCES users(id),
        other_id TEXT REFERENCES users(id),
        summary TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now(),
        UNIQUE(call_id, owner_id)
      )
    `);
  } catch (e) {
    console.log('[db] call_notes/call_summaries migration skip:', e.message);
  }

  // マイグレーション: 投稿のYouTube化(再生回数・チャンネル登録)。
  try {
    // 再生回数。既存のpostsにも0で付く。
    await pool.query('ALTER TABLE posts ADD COLUMN IF NOT EXISTS view_count INTEGER NOT NULL DEFAULT 0');
    // 動画の再生時間(秒)。投稿時にクライアントが測った値を保存し、フィードでは動画を読まずにバッジ表示する。
    await pool.query('ALTER TABLE posts ADD COLUMN IF NOT EXISTS duration_sec INTEGER');
    // 1ユーザー1回しか数えないための視聴記録。
    await pool.query(`
      CREATE TABLE IF NOT EXISTS post_views (
        post_id TEXT NOT NULL REFERENCES posts(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        created_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (post_id, user_id)
      )
    `);
    // チャンネル登録(subscriber が channel を登録)。channel は投稿者ユーザー。
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_subscriptions (
        subscriber_id TEXT NOT NULL REFERENCES users(id),
        channel_id TEXT NOT NULL REFERENCES users(id),
        created_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (subscriber_id, channel_id)
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_user_subs_channel ON user_subscriptions(channel_id)');
  } catch (e) {
    console.log('[db] posts view/subscription migration skip:', e.message);
  }

  // バグ報告・ユーザー通報
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        reporter_id TEXT NOT NULL REFERENCES users(id),
        target_id TEXT REFERENCES users(id),
        category TEXT,
        message TEXT NOT NULL,
        app_version TEXT,
        user_agent TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TIMESTAMP DEFAULT now(),
        resolved_at TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC)');
    // Claude(予約タスク)が手を付けた印とメモ(routes/claudeFeed.js)
    await pool.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS claude_note TEXT');
    await pool.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS claude_at TIMESTAMP');
    await pool.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS media_urls TEXT');
  } catch (e) {
    console.log('[db] reports migration skip:', e.message);
  }

  // コミュニティ機能
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS communities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        icon_url TEXT,
        owner_id TEXT NOT NULL REFERENCES users(id),
        invite_code TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS community_members (
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        role TEXT DEFAULT 'member',
        joined_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (community_id, user_id)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS community_channels (
        id TEXT PRIMARY KEY,
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS community_messages (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL REFERENCES community_channels(id) ON DELETE CASCADE,
        sender_id TEXT NOT NULL REFERENCES users(id),
        content TEXT NOT NULL,
        media_url TEXT,
        media_type TEXT,
        created_at TIMESTAMP DEFAULT now(),
        edited_at TIMESTAMP,
        deleted_at TIMESTAMP
      )
    `);
    // E2E暗号化。グループと同じ仕組み(共有鍵を各メンバー宛にX3DHで配る)。
    // 既存の平文メッセージは encrypted=false のまま残り、今まで通り読める。
    await pool.query('ALTER TABLE communities ADD COLUMN IF NOT EXISTS key_version INTEGER DEFAULT 1');
    await pool.query('ALTER TABLE communities ADD COLUMN IF NOT EXISTS rekey_needed BOOLEAN DEFAULT false');
    await pool.query('ALTER TABLE community_messages ADD COLUMN IF NOT EXISTS encrypted BOOLEAN DEFAULT false');
    await pool.query('ALTER TABLE community_messages ADD COLUMN IF NOT EXISTS key_version INTEGER');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS community_key_distributions (
        id TEXT PRIMARY KEY,
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        key_version INTEGER NOT NULL,
        encrypted_key TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now()
      )
    `);
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_ckd_unique ON community_key_distributions(community_id, user_id, key_version)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_cmsg_channel ON community_messages(channel_id, created_at)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_cmembers_user ON community_members(user_id)');
    // 管理者が外した人を、同じ招待コードで入り直させない
    await pool.query(`
      CREATE TABLE IF NOT EXISTS community_bans (
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        banned_by TEXT,
        created_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (community_id, user_id)
      )
    `);
  } catch (e) {
    console.log('[db] communities migration skip:', e.message);
  }

  // FCMトークン管理
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS fcm_tokens (
        user_id TEXT NOT NULL REFERENCES users(id),
        token TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT now(),
        PRIMARY KEY (user_id, token)
      )
    `);
  } catch (e) {
    console.log('[db] fcm_tokens migration skip:', e.message);
  }
  // 端末ごとのFCM暗号鍵(32バイト, Base64)。これがある端末には、FCMの data を暗号化して送る
  // (Googleのサーバーに送信者名などを読ませない)。古いAPKの行は NULL のままで、今まで通り平文。
  try {
    await pool.query('ALTER TABLE fcm_tokens ADD COLUMN IF NOT EXISTS push_key TEXT');
  } catch (e) {
    console.log('[db] fcm_tokens push_key migration skip:', e.message);
  }
  // 同じFCMトークンが複数アカウントに紐づいている行を整理する(最後に登録したアカウントだけ残す)。
  // 残っていると、別アカウントでの着信・通知がこの端末にも届く
  try {
    const r = await pool.query(`
      DELETE FROM fcm_tokens f USING fcm_tokens g
      WHERE f.token = g.token AND f.user_id <> g.user_id
        AND (f.updated_at < g.updated_at OR (f.updated_at = g.updated_at AND f.user_id < g.user_id))
    `);
    if (r.rowCount) console.log('[db] fcm_tokens: 重複トークンを整理しました:', r.rowCount);
  } catch (e) {
    console.log('[db] fcm_tokens dedupe skip:', e.message);
  }

  // アイコン画像(Cloudinaryに届かなかった時のサーバー保存先)とグループアイコンURL
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS icon_images (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BYTEA NOT NULL, created_at TIMESTAMP DEFAULT now())`);
    await pool.query('ALTER TABLE groups ADD COLUMN IF NOT EXISTS avatar_url TEXT');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_url TEXT');
  } catch (e) {
    console.log('[db] icon migration skip:', e.message);
  }

  // スタンプ(自作パック・マイスタンプ・お気に入り)
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS sticker_packs (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT,
      is_public INTEGER DEFAULT 1, add_count INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT now(), updated_at TIMESTAMP DEFAULT now(), deleted_at TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_sticker_packs_owner ON sticker_packs(owner_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS stickers (
      id TEXT PRIMARY KEY, pack_id TEXT NOT NULL, owner_id TEXT NOT NULL, position INTEGER DEFAULT 0,
      image_url TEXT NOT NULL, label TEXT, keywords TEXT, animated INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT now(), deleted_at TIMESTAMP)`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_stickers_pack ON stickers(pack_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS user_sticker_packs (
      user_id TEXT NOT NULL, pack_id TEXT NOT NULL, position INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0,
      added_at TIMESTAMP DEFAULT now(), PRIMARY KEY (user_id, pack_id))`);
    await pool.query(`CREATE TABLE IF NOT EXISTS user_sticker_favs (
      user_id TEXT NOT NULL, sticker_key TEXT NOT NULL, position INTEGER DEFAULT 0, PRIMARY KEY (user_id, sticker_key))`);
  } catch (e) {
    console.log('[db] sticker migration skip:', e.message);
  }

  // 管理Exeの操作ログ
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admin_audit (
        id TEXT PRIMARY KEY,
        at TIMESTAMP DEFAULT now(),
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        target_label TEXT,
        detail TEXT,
        ip TEXT
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit(at DESC)');
  } catch (e) {
    console.log('[db] admin_audit migration skip:', e.message);
  }

  console.log('[db] PostgreSQL に接続・スキーマ初期化しました');
}

// 戻り値: 変わった行の数(楽観ロックの「本当に自分が更新できたか」の判定に使う)
async function run(sql, params = []) {
  const r = await pool.query(toPgQuery(sql), params);
  return { changes: r.rowCount || 0 };
}

async function get(sql, params = []) {
  const res = await pool.query(toPgQuery(sql), params);
  return res.rows[0] || null;
}

async function all(sql, params = []) {
  const res = await pool.query(toPgQuery(sql), params);
  return res.rows;
}

module.exports = { initDB, run, get, all, localConnection };
