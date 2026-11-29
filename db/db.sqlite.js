// db.js
// -----------------------------------------------------------------------
// ローカル開発用: sql.js (pure-JS SQLite) を使用。
// 本番移行時: このファイルの中身を `pg` (node-postgres) に差し替えるだけで良いように
// スキーマは PostgreSQL 互換の型名で書いてある (SERIAL, TIMESTAMP など)。
// db/schema.postgres.sql に本番用スキーマも同梱している。
// -----------------------------------------------------------------------
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

// テスト時は SQLITE_FILE で別のファイルを使う(開発用DBを汚さない)
const DB_FILE = process.env.SQLITE_FILE || path.join(__dirname, 'ring.sqlite');

let SQL = null;
let db = null;

function persist() {
  const data = db.export();
  fs.writeFileSync(DB_FILE, Buffer.from(data));
}

async function initDB() {
  SQL = await initSqlJs();
  if (fs.existsSync(DB_FILE)) {
    const fileBuffer = fs.readFileSync(DB_FILE);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  // スキーマバージョンチェック - 既存の users テーブルに user_id がなければ再作成
  const tableInfo = db.exec('PRAGMA table_info(users)');
  const hasUserId = tableInfo.length > 0 && tableInfo[0].values.some(row => row[1] === 'user_id');

  if (!hasUserId && tableInfo.length > 0) {
    // 既存テーブルを削除して再作成（マイグレーション）
    console.log('Migrating users table - adding user_id field');
    db.run('DROP TABLE IF EXISTS friendships');
    db.run('DROP TABLE IF EXISTS users');
  }

  // messages テーブルのマイグレーションチェック（edited_at等の新カラム）
  const msgTableInfo = db.exec('PRAGMA table_info(messages)');
  const hasEditedAt = msgTableInfo.length > 0 && msgTableInfo[0].values.some(row => row[1] === 'edited_at');
  if (!hasEditedAt && msgTableInfo.length > 0) {
    console.log('Migrating messages table - adding edited_at/deleted_at/pinned_at');
    db.run('DROP TABLE IF EXISTS message_reactions');
    db.run('DROP TABLE IF EXISTS messages');
  }

  // messages テーブルのマイグレーションチェック（replied_to_id: リプライ機能用）。
  // 以前はこのチェックが無く、PostgreSQL側(db.postgres.js)ではALTER TABLEで
  // 追加されていたのにSQLite側では追加されておらず、ローカル開発環境で
  // メッセージ送信のたびに「no such column: replied_to_id」エラーが発生し、
  // 基本機能であるメッセージ送信自体が完全に壊れていた。
  const msgTableInfo2 = db.exec('PRAGMA table_info(messages)');
  const hasRepliedToId = msgTableInfo2.length > 0 && msgTableInfo2[0].values.some(row => row[1] === 'replied_to_id');
  if (!hasRepliedToId && msgTableInfo2.length > 0) {
    console.log('Migrating messages table - adding replied_to_id');
    db.run('DROP TABLE IF EXISTS message_reactions');
    db.run('DROP TABLE IF EXISTS messages');
  }
  // ブロック用: ブロックした相手から届いた分を受信者に見せない印
  const msgTableInfo3 = db.exec('PRAGMA table_info(messages)');
  if (msgTableInfo3.length > 0 && !msgTableInfo3[0].values.some(row => row[1] === 'hidden_for_recipient')) {
    db.run('ALTER TABLE messages ADD COLUMN hidden_for_recipient INTEGER DEFAULT 0');
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT,
      profile_pic TEXT,
      bio TEXT,
      public_key TEXT,
      token_revoked_at TEXT,
      email_verified_at TEXT,
      email_verify_required INTEGER DEFAULT 0,
      totp_secret TEXT,
      totp_enabled INTEGER DEFAULT 0,
      totp_last_step INTEGER DEFAULT 0,
      backup_codes TEXT,
      failed_login_count INTEGER DEFAULT 0,
      locked_until INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS key_backups (
      user_id TEXT PRIMARY KEY,
      blob TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_pubkeys (
      user_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      approve_after INTEGER,
      pending_sid TEXT,
      PRIMARY KEY (user_id, public_key)
    );

    CREATE TABLE IF NOT EXISTS device_prekeys (
      user_id TEXT NOT NULL,
      device_key TEXT NOT NULL,
      spk_id INTEGER NOT NULL,
      spk_pub TEXT NOT NULL,
      spk_sig TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_key)
    );

    CREATE TABLE IF NOT EXISTS device_otks (
      user_id TEXT NOT NULL,
      device_key TEXT NOT NULL,
      otk_id INTEGER NOT NULL,
      pub TEXT NOT NULL,
      PRIMARY KEY (device_key, otk_id)
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      username TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      expires_ms INTEGER NOT NULL,
      attempts INTEGER DEFAULT 0,
      last_sent_ms INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS auth_misses (
      key TEXT PRIMARY KEY,
      n INTEGER NOT NULL DEFAULT 0,
      since_ms INTEGER NOT NULL
    );

    -- 招待コードの持ち主が友だちから外した相手(コードで黙って戻れないように)
    CREATE TABLE IF NOT EXISTS invite_removals (
      owner_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      removed_ms INTEGER NOT NULL,
      PRIMARY KEY (owner_id, user_id)
    );

    -- 字幕(Deepgram)を人ごと・日ごとに使った秒数。再起動で消えないようにDBに置く
    CREATE TABLE IF NOT EXISTS call_assist_usage (
      user_id TEXT NOT NULL,
      day TEXT NOT NULL,
      seconds INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      device TEXT,
      ip TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
      revoked_at TEXT,
      revoked_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- トークリストの操作(ピン留め・ミュート・非表示・自分だけトーク削除)。db.postgres.js と同じ形
    CREATE TABLE IF NOT EXISTS chat_prefs (
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      peer_id TEXT NOT NULL,
      pinned_at INTEGER,
      muted INTEGER NOT NULL DEFAULT 0,
      hidden_at INTEGER,
      cleared_at INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, kind, peer_id)
    );

    CREATE TABLE IF NOT EXISTS app_kv (k TEXT PRIMARY KEY, v TEXT);

    -- 友だち招待コード(1人が複数作れて、1つのコードを複数人が使える)
    CREATE TABLE IF NOT EXISTS invite_codes (
      code TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      max_uses INTEGER,
      uses INTEGER NOT NULL DEFAULT 0,
      expires_ms INTEGER,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invite_codes_owner ON invite_codes(owner_id);
    CREATE TABLE IF NOT EXISTS invite_redemptions (
      code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      redeemed_ms INTEGER NOT NULL,
      PRIMARY KEY (code, user_id)
    );

    -- 招待コードで始めたゲストが、あとからメール+パスワードを付ける途中の状態(メールの持ち主だと確かめるコードを待っている間)
    CREATE TABLE IF NOT EXISTS guest_upgrades (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_ms INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_sent_ms INTEGER NOT NULL DEFAULT 0
    );

    -- 消えるメッセージ(会話ごとのタイマー)。conv_key は 'dm:<小さいID>:<大きいID>' または 'g:<groupId>'
    CREATE TABLE IF NOT EXISTS conversation_ttl (
      conv_key TEXT PRIMARY KEY,
      ttl_seconds INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS drive_files (
      file_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      size INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS group_message_reactions (
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (message_id, user_id, emoji)
    );

    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id TEXT NOT NULL,
      blocked_id TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (blocker_id, blocked_id)
    );

    CREATE TABLE IF NOT EXISTS email_codes (
      username TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      expires_ms INTEGER NOT NULL,
      attempts INTEGER DEFAULT 0,
      last_sent_ms INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS friendships (
      id TEXT PRIMARY KEY,
      user_a_id TEXT NOT NULL,
      user_b_id TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      requested_by TEXT NOT NULL,
      requested_at TEXT DEFAULT CURRENT_TIMESTAMP,
      accepted_at TEXT,
      UNIQUE(user_a_id, user_b_id),
      FOREIGN KEY (user_a_id) REFERENCES users(id),
      FOREIGN KEY (user_b_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS identity_keys (
      user_id TEXT PRIMARY KEY,
      identity_pubkey TEXT NOT NULL,
      signing_pubkey TEXT,
      signed_prekey_pub TEXT NOT NULL,
      signed_prekey_sig TEXT NOT NULL,
      registration_id INTEGER,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS one_time_prekeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      key_id INTEGER NOT NULL,
      pubkey TEXT NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      key_version INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at TEXT DEFAULT CURRENT_TIMESTAMP,
      left_at TEXT,
      PRIMARY KEY (group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS group_key_distributions (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      encrypted_group_key TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS group_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      content TEXT NOT NULL,
      msg_type TEXT DEFAULT 'text',
      encrypted INTEGER DEFAULT 0,
      key_version INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      edited_at TEXT,
      deleted_at TEXT,
      pinned_at TEXT,
      FOREIGN KEY (group_id) REFERENCES groups(id),
      FOREIGN KEY (sender_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS group_message_reads (
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      read_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (message_id, user_id),
      FOREIGN KEY (message_id) REFERENCES group_messages(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      recipient_id TEXT NOT NULL,
      content TEXT NOT NULL,
      msg_type TEXT DEFAULT 'text',
      encrypted INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      read_at TEXT,
      edited_at TEXT,
      deleted_at TEXT,
      pinned_at TEXT,
      replied_to_id TEXT,
      hidden_for_recipient INTEGER DEFAULT 0,
      FOREIGN KEY (sender_id) REFERENCES users(id),
      FOREIGN KEY (recipient_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS message_reactions (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(message_id, user_id, emoji),
      FOREIGN KEY (message_id) REFERENCES messages(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    -- テキストメッセージは中継のみ: オフライン時の一時保管用キュー
    -- (配送完了したらすぐ削除する = サーバーに永続保存しない設計)
    CREATE TABLE IF NOT EXISTS offline_queue (
      id TEXT PRIMARY KEY,
      recipient_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      msg_uuid TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 画像・動画メタデータ (実体はディスク/S3、7日でTTL削除)
    CREATE TABLE IF NOT EXISTS media_files (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      original_name TEXT,
      mime_type TEXT,
      size_bytes INTEGER,
      chunk_total INTEGER,
      chunk_received INTEGER DEFAULT 0,
      status TEXT DEFAULT 'uploading',
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- Web Push購読情報（VAPID）
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 投稿(タイムライン)機能。友達関係を問わず全ユーザーに公開される。
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL,
      text TEXT,
      media_url TEXT,
      media_type TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      edited_at TEXT,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS post_likes (
      post_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (post_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS post_comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS call_notes (
      id TEXT PRIMARY KEY,
      call_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      other_id TEXT,
      content TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(call_id, owner_id)
    );

    CREATE TABLE IF NOT EXISTS call_summaries (
      id TEXT PRIMARY KEY,
      call_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      other_id TEXT,
      summary TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(call_id, owner_id)
    );

    CREATE TABLE IF NOT EXISTS post_views (
      post_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (post_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS user_subscriptions (
      subscriber_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (subscriber_id, channel_id)
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      reporter_id TEXT NOT NULL,
      target_id TEXT,
      category TEXT,
      message TEXT NOT NULL,
      app_version TEXT,
      user_agent TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT
    );

    -- 管理Exeの操作ログ(誰が何をしたか。パスワードや鍵は入れない)
    CREATE TABLE IF NOT EXISTS admin_audit (
      id TEXT PRIMARY KEY,
      at TEXT DEFAULT CURRENT_TIMESTAMP,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      target_label TEXT,
      detail TEXT,
      ip TEXT
    );

    CREATE TABLE IF NOT EXISTS fcm_tokens (
      user_id TEXT NOT NULL,
      token TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, token)
    );

    CREATE TABLE IF NOT EXISTS icon_images (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- スタンプ(自作パック・マイスタンプ・お気に入り)
    CREATE TABLE IF NOT EXISTS sticker_packs (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      is_public INTEGER DEFAULT 1,
      add_count INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sticker_packs_owner ON sticker_packs(owner_id);
    CREATE TABLE IF NOT EXISTS stickers (
      id TEXT PRIMARY KEY,
      pack_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      position INTEGER DEFAULT 0,
      image_url TEXT NOT NULL,
      label TEXT,
      keywords TEXT,
      animated INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_stickers_pack ON stickers(pack_id);
    CREATE TABLE IF NOT EXISTS user_sticker_packs (
      user_id TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      position INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0,
      added_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, pack_id)
    );
    CREATE TABLE IF NOT EXISTS user_sticker_favs (
      user_id TEXT NOT NULL,
      sticker_key TEXT NOT NULL,
      position INTEGER DEFAULT 0,
      PRIMARY KEY (user_id, sticker_key)
    );

    CREATE TABLE IF NOT EXISTS communities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      icon_url TEXT,
      owner_id TEXT NOT NULL,
      invite_code TEXT UNIQUE,
      key_version INTEGER DEFAULT 1,
      rekey_needed INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS community_channels (
      id TEXT PRIMARY KEY,
      community_id TEXT NOT NULL,
      name TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS community_key_distributions (
      id TEXT PRIMARY KEY,
      community_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      encrypted_key TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS community_members (
      community_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT DEFAULT 'member',
      joined_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (community_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS community_bans (
      community_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      banned_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (community_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS community_messages (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      content TEXT NOT NULL,
      media_url TEXT,
      media_type TEXT,
      encrypted INTEGER DEFAULT 0,
      key_version INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      edited_at TEXT,
      deleted_at TEXT
    );
  `);

  // 本番(PostgreSQL)側で後から足した列を、既存のローカルDBにも足す。
  // 以前は banned_until が無く、ローカル(SQLite)ではログインした瞬間に「トークンが無効」になっていた
  const addCols = {
    users: [['banned_until', 'INTEGER'], ['ban_reason', 'TEXT'], ['real_name', 'TEXT'], ['banner_url', 'TEXT']],
    reports: [['claude_note', 'TEXT'], ['claude_at', 'TEXT'], ['media_urls', 'TEXT']],
    posts: [['view_count', 'INTEGER NOT NULL DEFAULT 0'], ['duration_sec', 'INTEGER']],
    groups: [['avatar_url', 'TEXT']],
    group_messages: [['replied_to_id', 'TEXT'], ['expires_at', 'TEXT']],
    messages: [['expires_at', 'TEXT']],
    key_backups: [['strong', 'INTEGER DEFAULT 0']],
    group_members: [['last_read_at', 'TEXT']],
    user_sessions: [['revoked_reason', 'TEXT'], ['key_proven', 'INTEGER']],
    communities: [['key_version', 'INTEGER DEFAULT 1'], ['rekey_needed', 'INTEGER DEFAULT 0']],
    community_messages: [['encrypted', 'INTEGER DEFAULT 0'], ['key_version', 'INTEGER']],
    fcm_tokens: [['push_key', 'TEXT']], // 端末ごとのFCM暗号鍵(db.postgres.js と同じ)
  };
  for (const [table, cols] of Object.entries(addCols)) {
    const info = db.exec(`PRAGMA table_info(${table})`);
    const have = new Set(info.length ? info[0].values.map(r => r[1]) : []);
    for (const [col, type] of cols) if (!have.has(col)) db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }

  // 期限つきの行だけを見る部分索引(掃除用)。列は上の addCols で足したあとに作る
  db.run('CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL');
  db.run('CREATE INDEX IF NOT EXISTS idx_group_messages_expires ON group_messages(expires_at) WHERE expires_at IS NOT NULL');

  persist();
  console.log('[db] initialized (' + DB_FILE + ')');
}

// --- ヘルパー ---
// PostgreSQL版と同じく Promise を返す(以前は同期関数で、db.run(...).catch(...) と書いた所で落ちていた)
async function run(sql, params = []) {
  db.run(sql, params);
  const changes = db.getRowsModified();
  persist();
  return { changes };
}

async function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  // get()は本来読み取り専用の想定だが、UPDATE...RETURNING等の書き込みを伴う
  // クエリもこの関数経由で呼ばれることがあるため、変更系キーワードを含む場合は
  // 保存しておく(persistを呼ばないとプロセス再起動時に変更が消える)。
  if (/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)) {
    persist();
  }
  return row;
}

async function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

module.exports = { initDB, run, get, all, persist };
