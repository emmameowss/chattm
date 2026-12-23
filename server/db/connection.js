import Database from "better-sqlite3";

const dbPath = process.env.DB_PATH || "./chat.db"
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");

export { db };

db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    username TEXT,
    text TEXT,
    image TEXT,
    owner_email TEXT,
    time INTEGER,
    is_token INTEGER DEFAULT 0,
    color TEXT,
    system INTEGER DEFAULT 0,
    mentions TEXT DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    ip TEXT
  );

  CREATE TABLE IF NOT EXISTS colors (
    email TEXT PRIMARY KEY,
    color TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mutes (
    email TEXT PRIMARY KEY,
    reason TEXT,
    until INTEGER
  );

  CREATE TABLE IF NOT EXISTS strikes (
    email TEXT PRIMARY KEY,
    count INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS bans (
    email TEXT PRIMARY KEY,
    reason TEXT
  );

  CREATE TABLE IF NOT EXISTS ip_bans (
    ip TEXT PRIMARY KEY
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS usernames (
    email TEXT PRIMARY KEY,
    username TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS handles (
    email TEXT PRIMARY KEY,
    handle TEXT NOT NULL UNIQUE,
    changed_at INTEGER,
    confirmed INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS handle_history (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL,
    old_handle TEXT NOT NULL,
    new_handle TEXT NOT NULL,
    changed_at INTEGER NOT NULL,
    source TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_handle_history_old ON handle_history(old_handle, changed_at);
  CREATE INDEX IF NOT EXISTS idx_handle_history_email ON handle_history(email);

  CREATE TABLE IF NOT EXISTS avatars (
    email TEXT PRIMARY KEY,
    url TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_emoji (
    shortcode TEXT PRIMARY KEY,
    url TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS message_reactions (
    message_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, emoji, email)
  );

  CREATE INDEX IF NOT EXISTS message_reactions_message ON message_reactions (message_id, created_at);

  CREATE TABLE IF NOT EXISTS mcp_connections (
    email TEXT NOT NULL,
    client_id TEXT NOT NULL,
    client_name TEXT,
    first_used_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (email, client_id)
  );

  CREATE TABLE IF NOT EXISTS user_settings (
    email TEXT PRIMARY KEY,
    dm_privacy TEXT NOT NULL DEFAULT 'everyone' CHECK (dm_privacy IN ('everyone', 'verified', 'nobody')),
    show_last_seen INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS verified_users (
    email TEXT PRIMARY KEY
  );

  CREATE TABLE IF NOT EXISTS red_verified_users (
    email TEXT PRIMARY KEY
  );

  CREATE TABLE IF NOT EXISTS profiles (
    email TEXT PRIMARY KEY,
    bio TEXT,
    status TEXT,
    pronouns TEXT,
    last_seen INTEGER
  );

  CREATE TABLE IF NOT EXISTS channels (
    name TEXT PRIMARY KEY,
    created_at INTEGER,
    created_by TEXT
  );

  CREATE TABLE IF NOT EXISTS polls (
    message_id TEXT PRIMARY KEY,
    anonymous INTEGER NOT NULL DEFAULT 0,
    ends_at INTEGER NOT NULL,
    ended_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS poll_options (
    message_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (message_id, position)
  );

  CREATE TABLE IF NOT EXISTS poll_votes (
    message_id TEXT NOT NULL,
    email TEXT NOT NULL,
    position INTEGER NOT NULL,
    voted_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, email)
  );

  CREATE TABLE IF NOT EXISTS roles (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'user'
  );

  CREATE TABLE IF NOT EXISTS hidden_users (
    email TEXT PRIMARY KEY
  );

  CREATE TABLE IF NOT EXISTS admin_2fa_exempt (
    email TEXT PRIMARY KEY
  );

  CREATE TABLE IF NOT EXISTS action_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    occurred_at INTEGER NOT NULL,
    actor_email TEXT NOT NULL,
    actor_username TEXT,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    category TEXT NOT NULL,
    target TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed', 'denied')),
    details_json TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
    target_type TEXT NOT NULL CHECK (target_type IN ('message', 'account', 'dm_message')),
    target_key TEXT NOT NULL,
    target_username TEXT,
    target_email TEXT,
    reporter_email TEXT NOT NULL,
    reporter_username TEXT,
    reporter_role TEXT NOT NULL DEFAULT 'user',
    reason TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    snapshot_json TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS profile_badges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    label TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    created_by TEXT
  );

  CREATE INDEX IF NOT EXISTS profile_badges_email ON profile_badges (email);

  CREATE TABLE IF NOT EXISTS badge_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    created_by TEXT,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS report_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL,
    occurred_at INTEGER NOT NULL,
    actor_email TEXT NOT NULL,
    actor_username TEXT,
    actor_role TEXT NOT NULL,
    note TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channel_reads (
    email TEXT NOT NULL,
    channel TEXT NOT NULL,
    last_read INTEGER NOT NULL,
    PRIMARY KEY (email, channel)
  );

  CREATE TABLE IF NOT EXISTS dm_blocks (
    blocker TEXT NOT NULL,
    blocked TEXT NOT NULL,
    PRIMARY KEY (blocker, blocked),
    CHECK (blocker <> blocked)
  );
`);

// SQLite cannot widen a CHECK constraint with ALTER TABLE. Preserve every
// report and note while replacing only the reports table, inside a transaction.
const reportsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'reports'").get().sql;
if (!reportsSchema.includes("'dm_message'")) {
  db.transaction(() => {
    const previousSequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'reports'").get()?.seq || 0;
    db.exec(reportsSchema.replace('CREATE TABLE reports', 'CREATE TABLE reports_dm_migration')
      .replace("'message', 'account'", "'message', 'account', 'dm_message'"));
    db.exec(`INSERT INTO reports_dm_migration SELECT * FROM reports;
      DROP TABLE reports;
      ALTER TABLE reports_dm_migration RENAME TO reports;`);
    db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'reports'").run(previousSequence);
  })();
}

const reportsPrivateSchema = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'reports'").get().sql;
if (!reportsPrivateSchema.includes("'private_message'")) {
  db.transaction(() => {
    const previousSequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'reports'").get()?.seq || 0;
    db.exec(reportsPrivateSchema.replace(/CREATE TABLE "?reports"?/, 'CREATE TABLE reports_pc_migration')
      .replace("'dm_message'", "'dm_message', 'private_message'"));
    db.exec(`INSERT INTO reports_pc_migration SELECT * FROM reports;
      DROP TABLE reports;
      ALTER TABLE reports_pc_migration RENAME TO reports;`);
    db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'reports'").run(previousSequence);
  })();
}

db.exec(`
  CREATE INDEX IF NOT EXISTS action_logs_time_idx ON action_logs (occurred_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS action_logs_category_time_idx ON action_logs (category, occurred_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS action_logs_actor_time_idx ON action_logs (actor_email, occurred_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS reports_status_time_idx ON reports (status, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS reports_target_idx ON reports (target_type, target_key);
  CREATE INDEX IF NOT EXISTS reports_reporter_idx ON reports (reporter_email, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS reports_open_duplicate_idx
    ON reports (reporter_email, target_type, target_key) WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS report_notes_report_time_idx ON report_notes (report_id, occurred_at, id);
`);

// seed the default channel (idempotent)
db.prepare(
  `INSERT OR IGNORE INTO channels (name, created_at, created_by) VALUES ('main', ?, 'system')`,
).run(Date.now());

// column migrations (run after CREATE TABLE so the tables exist)
try {
  db.exec("ALTER TABLE messages ADD COLUMN mentions TEXT DEFAULT '[]'");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN via TEXT");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN mcp_enabled INTEGER NOT NULL DEFAULT 0");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN badge_display TEXT");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN allow_channel_invites INTEGER NOT NULL DEFAULT 1");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN background TEXT");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN background_strength INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN saved_backgrounds TEXT");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN keywords TEXT");
} catch {}
try {
  db.exec("ALTER TABLE user_settings ADD COLUMN preferences TEXT");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN edited_at INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE channels ADD COLUMN topic TEXT");
} catch {}
try {
  db.exec("ALTER TABLE channels ADD COLUMN posting TEXT NOT NULL DEFAULT 'everyone'");
} catch {}
try {
  db.exec("ALTER TABLE channels ADD COLUMN slowmode INTEGER NOT NULL DEFAULT 0");
} catch {}
try {
  db.exec("ALTER TABLE channels ADD COLUMN position INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN pinned_at INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN pinned_by TEXT");
} catch {}
db.exec(`
  CREATE TABLE IF NOT EXISTS message_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL,
    previous_text TEXT,
    editor_email TEXT,
    edited_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS message_edits_message ON message_edits (message_id);
`);
try {
  db.exec("ALTER TABLE messages ADD COLUMN avatar_url TEXT");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN is_verified INTEGER DEFAULT 0");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN reply_to TEXT");
} catch {}
try {
  db.exec("ALTER TABLE messages ADD COLUMN channel TEXT DEFAULT 'main'");
} catch {}
try {
  db.exec("ALTER TABLE sessions ADD COLUMN clerk_id TEXT");
} catch {}
try {
  db.exec("ALTER TABLE sessions ADD COLUMN clerk_session_id TEXT");
} catch { }
try {
  db.exec("ALTER TABLE sessions ADD COLUMN role TEXT DEFAULT 'user'");
} catch {}
try {
  db.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT");
} catch {}
try {
  db.exec("ALTER TABLE bans ADD COLUMN ip TEXT");
} catch {}

// profiles column migrations
try {
  db.exec("ALTER TABLE profiles ADD COLUMN pronouns TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN last_seen INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN banner_url TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN banner_key TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN banner_focus_x INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN banner_focus_y INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN theme_top TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN theme_bottom TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN theme_preset TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN nameplate TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN avatar_ring TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN custom_status_emoji TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN custom_status_text TEXT");
} catch {}
try {
  db.exec("ALTER TABLE profiles ADD COLUMN custom_status_expires INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE profile_badges ADD COLUMN color TEXT NOT NULL DEFAULT ''");
} catch {}
try {
  db.exec("ALTER TABLE profile_badges ADD COLUMN position INTEGER");
} catch {}
try {
  db.exec("ALTER TABLE profile_badges ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
} catch {}
try {
  db.exec("ALTER TABLE profile_badges ADD COLUMN catalog_id INTEGER");
} catch {}
db.exec("CREATE INDEX IF NOT EXISTS profile_badges_catalog ON profile_badges (catalog_id)");

if (!db.prepare("SELECT 1 FROM settings WHERE key = 'red_verified_color_migrated'").get()) {
  db.transaction(() => {
    db.exec(`
      INSERT OR IGNORE INTO colors (email, color)
        SELECT email, 'red-verified' FROM red_verified_users;
      UPDATE messages SET color = 'red-verified'
        WHERE color IS NULL AND owner_email IN (SELECT email FROM red_verified_users);
      INSERT INTO settings (key, value) VALUES ('red_verified_color_migrated', '1');
    `);
  })();
}

// Verification notices belong to accounts, rather than individual browser tabs.
db.exec(`
  CREATE TABLE IF NOT EXISTS verification_notifications (
    id TEXT PRIMARY KEY, email TEXT NOT NULL, message TEXT NOT NULL,
    type TEXT NOT NULL, celebrate INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS verification_notifications_account_idx
    ON verification_notifications(email, created_at, id);
`);
try {
  db.exec("ALTER TABLE verification_notifications ADD COLUMN reason TEXT");
} catch {}

db.exec("CREATE INDEX IF NOT EXISTS messages_channel_time ON messages(channel, time)");
