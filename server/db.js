import Database from "better-sqlite3";
import { readFile } from "fs/promises";
import { existsSync } from "fs";
import { randomUUID } from "node:crypto";
import { createPrivateChannelStore } from "./private-channels.js";
import { deriveHandle, normalizeHandle } from "./handles.js";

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

// ─── Messages ────────────────────────────────────────────────────────────────

const stmts = {
  insertMessage: db.prepare(`
    INSERT OR REPLACE INTO messages (id, username, text, image, owner_email, time, is_token, color, system, mentions, avatar_url, is_verified, reply_to, channel, via)
    VALUES (@id, @username, @text, @image, @owner_email, @time, @is_token, @color, @system, @mentions, @avatar_url, @is_verified, @reply_to, @channel, @via)
  `),
  getMessages: db.prepare(`
    SELECT m.*, CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           r.username AS reply_username, r.owner_email AS reply_owner_email, r.system AS reply_system,
           r.text AS reply_text, r.image AS reply_image,
           r.color AS reply_color, r.avatar_url AS reply_avatar,
           r.is_token AS reply_is_token, r.is_verified AS reply_is_verified,
           CASE WHEN rv2.email IS NOT NULL THEN 1 ELSE 0 END AS reply_red_verified,
           us.badge_display AS badge_display, us2.badge_display AS reply_badge_display,
           ro.role AS owner_role, ro2.role AS reply_owner_role
    FROM (SELECT * FROM messages WHERE channel = ? ORDER BY time DESC LIMIT 100) m
    LEFT JOIN red_verified_users rv ON rv.email = m.owner_email
    LEFT JOIN user_settings us ON us.email = m.owner_email
    LEFT JOIN roles ro ON ro.email = m.owner_email
    LEFT JOIN messages r ON r.id = m.reply_to
    LEFT JOIN red_verified_users rv2 ON rv2.email = r.owner_email
    LEFT JOIN user_settings us2 ON us2.email = r.owner_email
    LEFT JOIN roles ro2 ON ro2.email = r.owner_email
    ORDER BY m.time ASC
  `),
  getAllMessages: db.prepare(`
    SELECT m.*, CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           r.username AS reply_username, r.owner_email AS reply_owner_email, r.system AS reply_system,
           r.text AS reply_text, r.image AS reply_image,
           r.color AS reply_color, r.avatar_url AS reply_avatar,
           r.is_token AS reply_is_token, r.is_verified AS reply_is_verified,
           CASE WHEN rv2.email IS NOT NULL THEN 1 ELSE 0 END AS reply_red_verified,
           us.badge_display AS badge_display, us2.badge_display AS reply_badge_display,
           ro.role AS owner_role, ro2.role AS reply_owner_role
    FROM messages m
    LEFT JOIN red_verified_users rv ON rv.email = m.owner_email
    LEFT JOIN user_settings us ON us.email = m.owner_email
    LEFT JOIN roles ro ON ro.email = m.owner_email
    LEFT JOIN messages r ON r.id = m.reply_to
    LEFT JOIN red_verified_users rv2 ON rv2.email = r.owner_email
    LEFT JOIN user_settings us2 ON us2.email = r.owner_email
    LEFT JOIN roles ro2 ON ro2.email = r.owner_email
    ORDER BY m.time ASC
  `),
  getMessageById: db.prepare(`
    SELECT m.*, CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           r.username AS reply_username, r.owner_email AS reply_owner_email, r.system AS reply_system,
           r.text AS reply_text, r.image AS reply_image,
           r.color AS reply_color, r.avatar_url AS reply_avatar,
           r.is_token AS reply_is_token, r.is_verified AS reply_is_verified,
           CASE WHEN rv2.email IS NOT NULL THEN 1 ELSE 0 END AS reply_red_verified,
           us.badge_display AS badge_display, us2.badge_display AS reply_badge_display,
           ro.role AS owner_role, ro2.role AS reply_owner_role
    FROM messages m
    LEFT JOIN red_verified_users rv ON rv.email = m.owner_email
    LEFT JOIN user_settings us ON us.email = m.owner_email
    LEFT JOIN roles ro ON ro.email = m.owner_email
    LEFT JOIN messages r ON r.id = m.reply_to
    LEFT JOIN red_verified_users rv2 ON rv2.email = r.owner_email
    LEFT JOIN user_settings us2 ON us2.email = r.owner_email
    LEFT JOIN roles ro2 ON ro2.email = r.owner_email
    WHERE m.id = ?
  `),
  deleteMessage: db.prepare(`DELETE FROM messages WHERE id = ?`),
  clearMessages: db.prepare(`DELETE FROM messages WHERE channel = ?`),
  deleteMessageEdits: db.prepare(`DELETE FROM message_edits WHERE message_id = ?`),
  deleteChannelMessageEdits: db.prepare(
    `DELETE FROM message_edits WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`,
  ),
  insertMessageEdit: db.prepare(
    `INSERT INTO message_edits (message_id, previous_text, editor_email, edited_at) VALUES (?, ?, ?, ?)`,
  ),
  updateMessageText: db.prepare(`UPDATE messages SET text = ?, mentions = ?, edited_at = ? WHERE id = ?`),
  setMessagePin: db.prepare(`UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE id = ?`),
  getPinnedIds: db.prepare(`SELECT id FROM messages WHERE channel = ? AND pinned_at IS NOT NULL ORDER BY pinned_at DESC`),

  // Reactions
  insertReaction: db.prepare(
    `INSERT OR IGNORE INTO message_reactions (message_id, emoji, email, created_at) VALUES (?, ?, ?, ?)`,
  ),
  deleteReaction: db.prepare(
    `DELETE FROM message_reactions WHERE message_id = ? AND emoji = ? AND email = ?`,
  ),
  hasReaction: db.prepare(
    `SELECT 1 FROM message_reactions WHERE message_id = ? AND emoji = ? AND email = ?`,
  ),
  countReactionEmoji: db.prepare(
    `SELECT COUNT(DISTINCT emoji) AS count FROM message_reactions WHERE message_id = ?`,
  ),
  getMessageReactions: db.prepare(`
    SELECT r.message_id, r.emoji, r.email, u.username
    FROM message_reactions r LEFT JOIN usernames u ON u.email = r.email
    WHERE r.message_id = ? ORDER BY r.created_at ASC
  `),
  getChannelReactions: db.prepare(`
    SELECT r.message_id, r.emoji, r.email, u.username
    FROM message_reactions r LEFT JOIN usernames u ON u.email = r.email
    WHERE r.message_id IN (SELECT id FROM messages WHERE channel = ? ORDER BY time DESC LIMIT 100)
    ORDER BY r.created_at ASC
  `),
  deleteMessageReactions: db.prepare(`DELETE FROM message_reactions WHERE message_id = ?`),
  deleteChannelReactions: db.prepare(
    `DELETE FROM message_reactions WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`,
  ),

  // Channels
  listChannels: db.prepare(
    `SELECT name, created_at, topic, posting, slowmode FROM channels ORDER BY created_at ASC`,
  ),
  getChannel: db.prepare(`SELECT name FROM channels WHERE name = ?`),
  insertChannel: db.prepare(
    `INSERT INTO channels (name, created_at, created_by) VALUES (?, ?, ?)`,
  ),
  deleteChannel: db.prepare(`DELETE FROM channels WHERE name = ?`),
  deleteChannelMessages: db.prepare(`DELETE FROM messages WHERE channel = ?`),

  insertPoll: db.prepare(`INSERT INTO polls (message_id, anonymous, ends_at) VALUES (?, ?, ?)`),
  insertPollOption: db.prepare(`INSERT INTO poll_options (message_id, position, text) VALUES (?, ?, ?)`),
  getPoll: db.prepare(`SELECT message_id, anonymous, ends_at, ended_at FROM polls WHERE message_id = ?`),
  getPollOptions: db.prepare(`SELECT position, text FROM poll_options WHERE message_id = ? ORDER BY position ASC`),
  getPollVotes: db.prepare(`SELECT email, position FROM poll_votes WHERE message_id = ? ORDER BY voted_at ASC`),
  upsertPollVote: db.prepare(
    `INSERT INTO poll_votes (message_id, email, position, voted_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(message_id, email) DO UPDATE SET position = excluded.position, voted_at = excluded.voted_at`,
  ),
  deletePollVote: db.prepare(`DELETE FROM poll_votes WHERE message_id = ? AND email = ?`),
  endPoll: db.prepare(`UPDATE polls SET ended_at = ? WHERE message_id = ? AND ended_at IS NULL`),
  listOpenPolls: db.prepare(`SELECT message_id, ends_at FROM polls WHERE ended_at IS NULL`),
  deleteMessagePoll: db.prepare(`DELETE FROM polls WHERE message_id = ?`),
  deleteMessagePollOptions: db.prepare(`DELETE FROM poll_options WHERE message_id = ?`),
  deleteMessagePollVotes: db.prepare(`DELETE FROM poll_votes WHERE message_id = ?`),
  deleteChannelPolls: db.prepare(`DELETE FROM polls WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`),
  deleteChannelPollOptions: db.prepare(`DELETE FROM poll_options WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`),
  deleteChannelPollVotes: db.prepare(`DELETE FROM poll_votes WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`),

  // Sessions
  getSession: db.prepare(`SELECT * FROM sessions WHERE id = ?`),
  upsertSession: db.prepare(
    `INSERT OR REPLACE INTO sessions (id, email, ip, clerk_id, clerk_session_id, role) VALUES (@id, @email, @ip, @clerk_id, @clerk_session_id, @role)`,
  ),
  deleteSession: db.prepare(`DELETE FROM sessions WHERE id = ?`),
  getLastIpByEmail: db.prepare(
    `SELECT ip FROM sessions WHERE email = ? AND ip IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
  ),

  // Colors
  getColor: db.prepare(`SELECT color FROM colors WHERE email = ?`),
  setColor: db.prepare(
    `INSERT OR REPLACE INTO colors (email, color) VALUES (?, ?)`,
  ),
  deleteColor: db.prepare(`DELETE FROM colors WHERE email = ?`),

  // Mutes
  getMute: db.prepare(`SELECT * FROM mutes WHERE email = ?`),
  setMute: db.prepare(
    `INSERT OR REPLACE INTO mutes (email, reason, until) VALUES (@email, @reason, @until)`,
  ),
  deleteMute: db.prepare(`DELETE FROM mutes WHERE email = ?`),
  getExpiredMutes: db.prepare(
    `SELECT email FROM mutes WHERE until IS NOT NULL AND until < ?`,
  ),

  // Strikes
  setStrikes: db.prepare(
    `INSERT OR REPLACE INTO strikes (email, count) VALUES (?, ?)`,
  ),
  deleteStrikes: db.prepare(`DELETE FROM strikes WHERE email = ?`),

  // Bans
  getBan: db.prepare(`SELECT reason, ip FROM bans WHERE email = ?`),
  addBan: db.prepare(
    `INSERT OR REPLACE INTO bans (email, reason, ip) VALUES (?, ?, ?)`,
  ),
  removeBan: db.prepare(`DELETE FROM bans WHERE email = ?`),
  getAllBans: db.prepare(`SELECT email FROM bans`),

  // IP bans
  getIpBan: db.prepare(`SELECT ip FROM ip_bans WHERE ip = ?`),
  addIpBan: db.prepare(`INSERT OR IGNORE INTO ip_bans (ip) VALUES (?)`),
  removeIpBan: db.prepare(`DELETE FROM ip_bans WHERE ip = ?`),
  getAllIpBans: db.prepare(`SELECT ip FROM ip_bans`),

  // Settings
  getSetting: db.prepare(`SELECT value FROM settings WHERE key = ?`),
  setSetting: db.prepare(
    `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
  ),

  // Usernames
  getStoredUsername: db.prepare(
    `SELECT username FROM usernames WHERE email = ?`,
  ),
  saveUsername: db.prepare(
    `INSERT OR REPLACE INTO usernames (email, username) VALUES (?, ?)`,
  ),
  getHandleRecord: db.prepare(
    `SELECT handle, changed_at, confirmed FROM handles WHERE email = ?`,
  ),
  getHandleHolder: db.prepare(
    `SELECT email, confirmed FROM handles WHERE handle = ?`,
  ),
  saveHandle: db.prepare(
    `INSERT INTO handles (email, handle, changed_at, confirmed) VALUES (@email, @handle, @changed_at, @confirmed)
     ON CONFLICT(email) DO UPDATE SET handle = excluded.handle, confirmed = excluded.confirmed,
       changed_at = CASE WHEN @keep_changed THEN handles.changed_at ELSE excluded.changed_at END`,
  ),

  // Avatars
  getAvatar: db.prepare(`SELECT url FROM avatars WHERE email = ?`),
  setAvatar: db.prepare(
    `INSERT OR REPLACE INTO avatars (email, url) VALUES (?, ?)`,
  ),
  deleteAvatar: db.prepare(`DELETE FROM avatars WHERE email = ?`),

  // Custom emoji
  getCustomEmoji: db.prepare(
    `SELECT shortcode, url FROM custom_emoji ORDER BY shortcode`,
  ),
  addCustomEmoji: db.prepare(
    `INSERT OR REPLACE INTO custom_emoji (shortcode, url) VALUES (?, ?)`,
  ),
  removeCustomEmoji: db.prepare(`DELETE FROM custom_emoji WHERE shortcode = ?`),

  // Verified users
  isVerified: db.prepare(`SELECT 1 FROM verified_users WHERE email = ?`),
  setVerified: db.prepare(
    `INSERT OR IGNORE INTO verified_users (email) VALUES (?)`,
  ),
  removeVerified: db.prepare(`DELETE FROM verified_users WHERE email = ?`),

  // Red verified users
  isRedVerified: db.prepare(`SELECT 1 FROM red_verified_users WHERE email = ?`),
  setRedVerified: db.prepare(
    `INSERT OR IGNORE INTO red_verified_users (email) VALUES (?)`,
  ),
  removeRedVerified: db.prepare(
    `DELETE FROM red_verified_users WHERE email = ?`,
  ),

  // Stats
  countUsers: db.prepare(
    `SELECT COUNT(DISTINCT email) AS n FROM sessions WHERE clerk_id IS NOT NULL`,
  ),
  countMessages: db.prepare(
    `SELECT COUNT(*) AS n FROM messages WHERE system = 0`,
  ),
  countEmoji: db.prepare(`SELECT COUNT(*) AS n FROM custom_emoji`),
  countChannels: db.prepare(`SELECT COUNT(*) AS n FROM channels`),
  countReactions: db.prepare(`SELECT COUNT(*) AS n FROM message_reactions`),
  countPolls: db.prepare(`SELECT COUNT(*) AS n FROM polls`),
  hourlyMessages: db.prepare(
    `SELECT (time / 3600000) * 3600000 AS hour, COUNT(*) AS count FROM messages
     WHERE time >= ? AND system = 0 AND channel IN (SELECT name FROM channels)
     GROUP BY hour ORDER BY hour`,
  ),
  incrTotalMessages: db.prepare(
    `INSERT INTO settings (key, value) VALUES ('total_messages_sent', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
  ),
  getTotalMessages: db.prepare(
    `SELECT value FROM settings WHERE key = 'total_messages_sent'`,
  ),

  // Profiles
  getProfileData: db.prepare(
    `SELECT bio, status, pronouns, last_seen, banner_url, banner_key, banner_focus_x, banner_focus_y,
            theme_top, theme_bottom, theme_preset, nameplate, avatar_ring,
            custom_status_emoji, custom_status_text, custom_status_expires
     FROM profiles WHERE email = ?`,
  ),
  getProfileBannerKey: db.prepare(`SELECT banner_key FROM profiles WHERE email = ?`),
  setProfileBanner: db.prepare(
    `INSERT INTO profiles (email, banner_url, banner_key, banner_focus_x, banner_focus_y) VALUES (?, ?, ?, 50, 50)
     ON CONFLICT(email) DO UPDATE SET banner_url = excluded.banner_url, banner_key = excluded.banner_key,
       banner_focus_x = 50, banner_focus_y = 50`,
  ),
  clearProfileBanner: db.prepare(
    `UPDATE profiles SET banner_url = NULL, banner_key = NULL, banner_focus_x = NULL, banner_focus_y = NULL WHERE email = ?`,
  ),
  setProfileBannerFocus: db.prepare(
    `INSERT INTO profiles (email, banner_focus_x, banner_focus_y) VALUES (?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET banner_focus_x = excluded.banner_focus_x, banner_focus_y = excluded.banner_focus_y`,
  ),
  setCustomStatus: db.prepare(
    `INSERT INTO profiles (email, custom_status_emoji, custom_status_text, custom_status_expires) VALUES (?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET custom_status_emoji = excluded.custom_status_emoji,
       custom_status_text = excluded.custom_status_text, custom_status_expires = excluded.custom_status_expires`,
  ),
  clearCustomStatus: db.prepare(
    `UPDATE profiles SET custom_status_emoji = NULL, custom_status_text = NULL, custom_status_expires = NULL WHERE email = ?`,
  ),
  clearExpiredCustomStatuses: db.prepare(
    `UPDATE profiles SET custom_status_emoji = NULL, custom_status_text = NULL, custom_status_expires = NULL
     WHERE custom_status_expires IS NOT NULL AND custom_status_expires <= ? RETURNING email`,
  ),
  setProfileTheme: db.prepare(
    `INSERT INTO profiles (email, theme_top, theme_bottom, theme_preset) VALUES (?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET theme_top = excluded.theme_top, theme_bottom = excluded.theme_bottom,
       theme_preset = excluded.theme_preset`,
  ),
  setProfileNameplate: db.prepare(
    `INSERT INTO profiles (email, nameplate) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET nameplate = excluded.nameplate`,
  ),
  setProfileAvatarRing: db.prepare(
    `INSERT INTO profiles (email, avatar_ring) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET avatar_ring = excluded.avatar_ring`,
  ),
  setProfileBio: db.prepare(
    `INSERT INTO profiles (email, bio) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET bio = excluded.bio`,
  ),
  setProfileStatus: db.prepare(
    `INSERT INTO profiles (email, status) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET status = excluded.status`,
  ),
  setProfilePronouns: db.prepare(
    `INSERT INTO profiles (email, pronouns) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET pronouns = excluded.pronouns`,
  ),
  setLastSeen: db.prepare(
    `INSERT INTO profiles (email, last_seen) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET last_seen = excluded.last_seen`,
  ),
  getRecentUsers: db.prepare(`
    SELECT p.email, p.last_seen, u.username,
           p.status, p.bio, p.pronouns, p.nameplate, p.avatar_ring,
           c.color,
           a.url AS avatar,
           CASE WHEN v.email IS NOT NULL THEN 1 ELSE 0 END AS verified,
           CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           COALESCE(r.role, 'user') AS role
    FROM profiles p
    JOIN usernames u ON u.email = p.email
    LEFT JOIN colors c ON c.email = p.email
    LEFT JOIN avatars a ON a.email = p.email
    LEFT JOIN verified_users v ON v.email = p.email
    LEFT JOIN red_verified_users rv ON rv.email = p.email
    LEFT JOIN roles r on r.email = p.email
    WHERE p.last_seen > ?
    ORDER BY p.last_seen DESC LIMIT 100
  `),

  // roles
  getRole: db.prepare(`SELECT role FROM roles WHERE email = ?`),
  setRole: db.prepare(`INSERT OR REPLACE INTO roles (email, role) VALUES (?, ?)`),

  // hidden_users
  isHidden: db.prepare(`SELECT 1 FROM hidden_users WHERE lower(email) = lower(?)`),
  getHiddenUsers: db.prepare(`SELECT DISTINCT lower(email) AS email FROM hidden_users ORDER BY lower(email)`),
  setHidden: db.prepare(`INSERT OR IGNORE INTO hidden_users (email) VALUES (?)`),
  removeHidden: db.prepare(`DELETE FROM hidden_users WHERE lower(email) = lower(?)`),

  // Action audit log
  insertActionLog: db.prepare(`
    INSERT INTO action_logs
      (occurred_at, actor_email, actor_username, actor_role, action, category, target, outcome, details_json)
    VALUES
      (@occurred_at, @actor_email, @actor_username, @actor_role, @action, @category, @target, @outcome, @details_json)
  `),
  pruneActionLogs: db.prepare(`
    DELETE FROM action_logs
    WHERE id NOT IN (SELECT id FROM action_logs ORDER BY id DESC LIMIT ?)
  `)
};

const insertActionLogTransaction = db.transaction((record) => {
  const result = stmts.insertActionLog.run(record);
  if (Number(result.lastInsertRowid) > 10_000) stmts.pruneActionLogs.run(10_000);
  return Number(result.lastInsertRowid);
});

// ─── Message API ─────────────────────────────────────────────────────────────

export const BADGE_DISPLAY_VALUES = ["none", "verified", "red", "owner"];

export function applyBadgeDisplay({ owner, verified, redVerified }, display, role = "user") {
  const has = { owner: !!owner, verified: !!verified, red: !!redVerified };
  const allUnlocked = ["admin", "owner"].includes(role);
  if (display === "none") return { owner: false, verified: false, redVerified: false };
  if (display && (allUnlocked || has[display])) return { owner: display === "owner", verified: display === "verified", redVerified: display === "red" };
  return { owner: has.owner, verified: has.verified, redVerified: has.red };
}

function currentName(email, system, stored) {
  if (!email || system || stored == null) return stored;
  return stmts.getStoredUsername.get(email)?.username ?? stored;
}

function mapMessageRow(row) {
  const badges = applyBadgeDisplay({ owner: row.is_token, verified: row.is_verified, redVerified: row.red_verified }, row.badge_display, row.owner_role);
  const replyBadges = applyBadgeDisplay({ owner: row.reply_is_token, verified: row.reply_is_verified, redVerified: row.reply_red_verified }, row.reply_badge_display, row.reply_owner_role);
  return {
    id: row.id,
    username: currentName(row.owner_email, row.system, row.username),
    handle: row.system ? null : getHandle(row.owner_email),
    text: row.text,
    image: row.image,
    ownerEmail: row.owner_email,
    time: row.time,
    isToken: badges.owner,
    color: row.color,
    system: !!row.system,
    channel: row.channel ?? "main",
    mentions: JSON.parse(row.mentions || "[]"),
    avatar: row.avatar_url ?? null,
    verified: badges.verified,
    redVerified: badges.redVerified,
    via: row.via ?? null,
    editedAt: row.edited_at ?? null,
    pinned: row.pinned_at != null,
    replyTo: row.reply_to
      ? {
          id: row.reply_to,
          username: currentName(row.reply_owner_email, row.reply_system, row.reply_username ?? null),
          handle: row.reply_system ? null : getHandle(row.reply_owner_email),
          text: row.reply_text ?? null,
          image: row.reply_image ?? null,
          color: row.reply_color ?? null,
          avatar: row.reply_avatar ?? null,
          isToken: replyBadges.owner,
          verified: replyBadges.verified,
          redVerified: replyBadges.redVerified,
          deleted: row.reply_username == null,
        }
      : null,
  };
}

export function getAllHistory() {
  return stmts.getAllMessages.all().map(mapMessageRow);
}

export function getHistory(channel = "main") {
  const reactions = new Map();
  for (const row of stmts.getChannelReactions.all(channel)) {
    if (!reactions.has(row.message_id)) reactions.set(row.message_id, []);
    reactions.get(row.message_id).push(mapReactionRow(row));
  }
  return stmts.getMessages.all(channel).map(row => ({
    ...mapMessageRow(row),
    reactions: reactions.get(row.id) ?? [],
  }));
}

function mapReactionRow(row) {
  return { emoji: row.emoji, email: row.email, username: row.username || row.email.split("@")[0] };
}

export function getMessageReactions(messageId) {
  return stmts.getMessageReactions.all(messageId).map(mapReactionRow);
}

export function toggleReaction(messageId, emoji, email, maxEmoji) {
  return db.transaction(() => {
    if (stmts.hasReaction.get(messageId, emoji, email)) {
      stmts.deleteReaction.run(messageId, emoji, email);
      return "removed";
    }
    const existingEmoji = stmts.getMessageReactions.all(messageId).some(row => row.emoji === emoji);
    if (!existingEmoji && stmts.countReactionEmoji.get(messageId).count >= maxEmoji) return "limit";
    stmts.insertReaction.run(messageId, emoji, email, Date.now());
    return "added";
  })();
}

export function listChannels() {
  return stmts.listChannels
    .all()
    .map((r) => ({
      name: r.name,
      createdAt: r.created_at,
      createdBy: r.created_by,
      topic: r.topic ?? null,
      posting: r.posting === "staff" ? "staff" : "everyone",
      slowmode: r.slowmode ?? 0,
    }));
}

export function getChannelSlowmode(name) {
  return db.prepare("SELECT slowmode FROM channels WHERE name = ?").get(name)?.slowmode ?? 0;
}

export function setChannelSlowmode(name, seconds) {
  db.prepare("UPDATE channels SET slowmode = ? WHERE name = ?").run(seconds, name);
}

export function getChannelPosting(name) {
  return db.prepare("SELECT posting FROM channels WHERE name = ?").get(name)?.posting === "staff" ? "staff" : "everyone";
}

export function setChannelPosting(name, posting) {
  db.prepare("UPDATE channels SET posting = ? WHERE name = ?").run(posting === "staff" ? "staff" : "everyone", name);
}

export function renameChannel(from, to) {
  db.transaction(() => {
    db.prepare("UPDATE channels SET name = ? WHERE name = ?").run(to, from);
    db.prepare("UPDATE messages SET channel = ? WHERE channel = ?").run(to, from);
  })();
}

export function setChannelTopic(name, topic) {
  db.prepare("UPDATE channels SET topic = ? WHERE name = ?").run(topic, name);
}

export function channelExists(name) {
  return !!stmts.getChannel.get(name);
}

export function createChannel(name, email) {
  stmts.insertChannel.run(name, Date.now(), email);
}

export function deleteChannel(name) {
  const t = db.transaction(() => {
    stmts.deleteChannelReactions.run(name);
    deleteChannelPollRows(name);
    stmts.deleteChannelMessages.run(name);
    stmts.deleteChannel.run(name);
  });
  t();
}

export function getMessageById(id) {
  const row = stmts.getMessageById.get(id);
  return row ? mapMessageRow(row) : null;
}

export function getMessagesAround(id, size = 40) {
  const target = db.prepare("SELECT rowid AS seq, channel, time FROM messages WHERE id = ?").get(id);
  if (!target) return [];
  const { channel, time, seq } = target;
  const before = db.prepare(`SELECT id FROM messages WHERE channel = ? AND (time, rowid) < (?, ?)
    ORDER BY time DESC, rowid DESC LIMIT ?`).all(channel, time, seq, size).reverse();
  const after = db.prepare(`SELECT id FROM messages WHERE channel = ? AND (time, rowid) > (?, ?)
    ORDER BY time, rowid LIMIT ?`).all(channel, time, seq, size);
  return [...before, { id }, ...after].map(row => ({ ...getMessageById(row.id), reactions: getMessageReactions(row.id) }));
}

export function editMessageText(id, text, mentions, editorEmail) {
  return db.transaction(() => {
    const current = db.prepare("SELECT text FROM messages WHERE id = ?").get(id);
    if (!current) return null;
    const editedAt = Date.now();
    stmts.insertMessageEdit.run(id, current.text, editorEmail, editedAt);
    stmts.updateMessageText.run(text, JSON.stringify(mentions), editedAt, id);
    return editedAt;
  })();
}

export function setMessagePinned(id, pinnedBy) {
  stmts.setMessagePin.run(pinnedBy ? Date.now() : null, pinnedBy ?? null, id);
}

export function getPinnedMessages(channel) {
  return stmts.getPinnedIds.all(channel).map(row => getMessageById(row.id)).filter(Boolean);
}

export function addMessage(msg) {
  stmts.insertMessage.run({
    id: msg.id,
    username: msg.username,
    text: msg.text ?? null,
    image: msg.image ?? null,
    owner_email: msg.ownerEmail ?? null,
    time: msg.time,
    is_token: msg.isToken ? 1 : 0,
    color: msg.color ?? null,
    system: msg.system ? 1 : 0,
    mentions: JSON.stringify(msg.mentions ?? []),
    avatar_url: msg.avatar ?? null,
    is_verified: msg.verified ? 1 : 0,
    reply_to: msg.replyTo ?? null,
    channel: msg.channel ?? "main",
    via: msg.via ?? null,
  });
  if (!msg.system) stmts.incrTotalMessages.run();
}

export function deleteMessage(id) {
  db.transaction(() => {
    stmts.deleteMessageReactions.run(id);
    stmts.deleteMessageEdits.run(id);
    stmts.deleteMessagePollVotes.run(id);
    stmts.deleteMessagePollOptions.run(id);
    stmts.deleteMessagePoll.run(id);
    stmts.deleteMessage.run(id);
  })();
}

function deleteChannelPollRows(channel) {
  stmts.deleteChannelPollVotes.run(channel);
  stmts.deleteChannelPollOptions.run(channel);
  stmts.deleteChannelPolls.run(channel);
}

export function clearMessages(channel = "main") {
  db.transaction(() => {
    stmts.deleteChannelReactions.run(channel);
    stmts.deleteChannelMessageEdits.run(channel);
    deleteChannelPollRows(channel);
    stmts.clearMessages.run(channel);
  })();
}

export function addPollMessage(msg, poll) {
  db.transaction(() => {
    addMessage(msg);
    stmts.insertPoll.run(msg.id, poll.anonymous ? 1 : 0, poll.endsAt);
    poll.options.forEach((text, position) => stmts.insertPollOption.run(msg.id, position, text));
  })();
}

export function getPoll(messageId) {
  const row = stmts.getPoll.get(messageId);
  if (!row) return null;
  return {
    messageId: row.message_id,
    anonymous: !!row.anonymous,
    endsAt: row.ends_at,
    endedAt: row.ended_at ?? null,
    options: stmts.getPollOptions.all(messageId),
    votes: stmts.getPollVotes.all(messageId),
  };
}

export function setPollVote(messageId, email, position) {
  if (position === null) stmts.deletePollVote.run(messageId, email);
  else stmts.upsertPollVote.run(messageId, email, position, Date.now());
}

export function endPoll(messageId, time) {
  return stmts.endPoll.run(time, messageId).changes > 0;
}

export function listOpenPolls() {
  return stmts.listOpenPolls.all().map((r) => ({ messageId: r.message_id, endsAt: r.ends_at }));
}

// ─── Session API ─────────────────────────────────────────────────────────────

export function getSession(id) {
  const row = stmts.getSession.get(id);
  if (!row) return null;
  return {
    email: row.email,
    ip: row.ip,
    clerkId: row.clerk_id ?? null,
    clerkSessionId: row.clerk_session_id ?? null,
    role: row.role ?? "user",
  };
}

export function saveSession(id, data) {
  stmts.upsertSession.run({
    id,
    email: data.email,
    ip: data.ip ?? null,
    clerk_id: data.clerkId ?? null,
    clerk_session_id: data.clerkSessionId ?? null,
    role: data.role ?? "user",
  });
}

export function deleteSession(id) {
  stmts.deleteSession.run(id);
}

export function getLastIpByEmail(email) {
  return stmts.getLastIpByEmail.get(email)?.ip ?? null;
}

// ─── Color API ───────────────────────────────────────────────────────────────

export function getColor(email) {
  return stmts.getColor.get(email)?.color ?? null;
}

export function setColor(email, color) {
  stmts.setColor.run(email, color);
}

export function deleteColor(email) {
  stmts.deleteColor.run(email);
}

// ─── Mute API ────────────────────────────────────────────────────────────────

export function getMute(email) {
  const row = stmts.getMute.get(email);
  if (!row) return null;
  return { reason: row.reason, until: row.until };
}

export function setMute(email, reason, until) {
  stmts.setMute.run({ email, reason, until: until ?? null });
}

export function deleteMute(email) {
  stmts.deleteMute.run(email);
}

export function getExpiredMutes(now) {
  return stmts.getExpiredMutes.all(now).map((r) => r.email);
}

// ─── Strike API ──────────────────────────────────────────────────────────────

export function deleteStrikes(email) {
  stmts.deleteStrikes.run(email);
}

// ─── Ban API ─────────────────────────────────────────────────────────────────

export function isBanned(email) {
  return !!stmts.getBan.get(email);
}

export function getBanReason(email) {
  return stmts.getBan.get(email)?.reason ?? null;
}

export function getBanIp(email) {
  return stmts.getBan.get(email)?.ip ?? null;
}

export function addBan(email, reason, ip = null) {
  stmts.addBan.run(email, reason ?? null, ip ?? null);
}

export function removeBan(email) {
  stmts.removeBan.run(email);
}

// ─── IP Ban API ──────────────────────────────────────────────────────────────

export function isIpBanned(ip) {
  return !!stmts.getIpBan.get(ip);
}

export function addIpBan(ip) {
  if (!ip) return;
  stmts.addIpBan.run(ip);
}

export function removeIpBan(ip) {
  if (!ip) return;
  stmts.removeIpBan.run(ip);
}

// ─── Settings API ────────────────────────────────────────────────────────────

export function getSetting(key) {
  return stmts.getSetting.get(key)?.value ?? null;
}

export function setSetting(key, value) {
  stmts.setSetting.run(key, String(value));
}

// ─── Username API ────────────────────────────────────────────────────────────

export function getStoredUsername(email) {
  return stmts.getStoredUsername.get(email)?.username ?? null;
}

export function saveUsername(email, username) {
  stmts.saveUsername.run(email, username);
}

export function getHandleRecord(email) {
  const row = stmts.getHandleRecord.get(email);
  return row ? { handle: row.handle, changedAt: row.changed_at, confirmed: row.confirmed } : null;
}

export function getHandle(email) {
  return email ? stmts.getHandleRecord.get(email)?.handle ?? null : null;
}

export function getHandleHolder(handle) {
  return stmts.getHandleHolder.get(normalizeHandle(handle)) ?? null;
}

export function getEmailByHandle(input) {
  return getHandleHolder(input)?.email ?? null;
}

export function isHandleTaken(handle, exceptEmail) {
  const holder = getHandleHolder(handle);
  return !!holder && holder.email !== exceptEmail;
}

export function saveHandle(email, handle, { confirmed = 0, changedAt, source = "user" } = {}) {
  const next = normalizeHandle(handle);
  db.transaction(() => {
    const previous = getHandle(email);
    stmts.saveHandle.run({ email, handle: next, confirmed: confirmed ? 1 : 0,
      changed_at: changedAt ?? null, keep_changed: changedAt === undefined ? 1 : 0 });
    if (previous && previous !== next) {
      db.prepare(`INSERT INTO handle_history (email, old_handle, new_handle, changed_at, source)
        VALUES (?, ?, ?, ?, ?)`).run(email, previous, next, changedAt ?? Date.now(), source);
    }
  })();
}

export function getHandleHistory(email) {
  return db.prepare(`SELECT old_handle, new_handle, changed_at, source FROM handle_history
    WHERE email = ? ORDER BY changed_at DESC, id DESC`).all(email)
    .map((row) => ({ oldHandle: row.old_handle, newHandle: row.new_handle, changedAt: row.changed_at, source: row.source }));
}

export function getEmailByHandleAt(input, time) {
  const row = db.prepare(`SELECT email FROM handle_history WHERE old_handle = ? AND changed_at > ?
    ORDER BY changed_at, id LIMIT 1`).get(normalizeHandle(input), time);
  return row?.email ?? getEmailByHandle(input);
}

export function ensureHandle(email, name) {
  const existing = getHandle(email);
  if (existing) return existing;
  const handle = deriveHandle(name, (h) => !!getHandleHolder(h));
  saveHandle(email, handle, { confirmed: 0, changedAt: null });
  return handle;
}

export function seedHandles() {
  return db.transaction(() => {
    const rows = db.prepare(`SELECT u.email, u.username FROM usernames u
      LEFT JOIN handles h ON h.email = u.email WHERE h.email IS NULL ORDER BY u.rowid`).all();
    for (const row of rows) ensureHandle(row.email, row.username);
    return rows.length;
  })();
}

export function searchHandles(query, limit) {
  const pattern = `${String(query).replace(/^@/, "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db.prepare(`SELECT h.handle, COALESCE(u.username, h.handle) AS username, h.email FROM handles h
    LEFT JOIN usernames u ON u.email = h.email
    WHERE h.handle LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\'
    ORDER BY h.handle LIMIT ?`).all(pattern, pattern, limit);
}

// ─── Avatar API ──────────────────────────────────────────────────────────────

export function getAvatar(email) {
  return stmts.getAvatar.get(email)?.url ?? null;
}

export function setAvatar(email, url) {
  stmts.setAvatar.run(email, url);
}

export function deleteAvatar(email) {
  stmts.deleteAvatar.run(email);
}

// ─── Custom Emoji API ────────────────────────────────────────────────────────

export function getCustomEmoji() {
  const result = {};
  for (const { shortcode, url } of stmts.getCustomEmoji.all())
    result[shortcode] = url;
  return result;
}

export function addCustomEmoji(shortcode, url) {
  stmts.addCustomEmoji.run(shortcode, url);
}

export function removeCustomEmoji(shortcode) {
  stmts.removeCustomEmoji.run(shortcode);
}

// ─── Verified Users API ──────────────────────────────────────────────────────

export function isVerified(email) {
  return !!stmts.isVerified.get(email);
}

export function setVerified(email) {
  stmts.setVerified.run(email);
}

export function removeVerified(email) {
  stmts.removeVerified.run(email);
}

export function isRedVerified(email) {
  return !!stmts.isRedVerified.get(email);
}

export function setRedVerified(email) {
  stmts.setRedVerified.run(email);
}

export function removeRedVerified(email) {
  stmts.removeRedVerified.run(email);
}

// ─── Profile API ─────────────────────────────────────────────────────────────

export function getProfileData(email) {
  const row = stmts.getProfileData.get(email);
  return {
    bio: row?.bio ?? null,
    status: row?.status ?? null,
    pronouns: row?.pronouns ?? null,
    lastSeen: row?.last_seen ?? null,
    bannerUrl: row?.banner_url ?? null,
    bannerKey: row?.banner_key ?? null,
    bannerFocusX: row?.banner_focus_x ?? 50,
    bannerFocusY: row?.banner_focus_y ?? 50,
    themeTop: row?.theme_top ?? null,
    themeBottom: row?.theme_bottom ?? null,
    themePreset: row?.theme_preset ?? null,
    nameplate: row?.nameplate ?? null,
    avatarRing: row?.avatar_ring ?? null,
    customStatusEmoji: row?.custom_status_emoji ?? null,
    customStatusText: row?.custom_status_text ?? null,
    customStatusExpires: row?.custom_status_expires ?? null,
  };
}

export const setProfileBanner = db.transaction((email, { url, key }) => {
  const previous = stmts.getProfileBannerKey.get(email)?.banner_key ?? null;
  stmts.setProfileBanner.run(email, url, key);
  return previous;
});

export const clearProfileBanner = db.transaction(email => {
  const previous = stmts.getProfileBannerKey.get(email)?.banner_key ?? null;
  stmts.clearProfileBanner.run(email);
  return previous;
});

export function setProfileBannerFocus(email, x, y) {
  stmts.setProfileBannerFocus.run(email, x, y);
}

export function setProfileTheme(email, { top = null, bottom = null, preset = null }) {
  stmts.setProfileTheme.run(email, top, bottom, preset);
}

export function setCustomStatus(email, { emoji = "", text = "", expiresAt = null }) {
  stmts.setCustomStatus.run(email, emoji || null, text || null, expiresAt);
}

const profileBadgeStmts = {
  list: db.prepare(`SELECT b.id, COALESCE(c.label, b.label) AS label, COALESCE(c.emoji, b.emoji) AS emoji,
      COALESCE(c.color, b.color, '') AS color, b.hidden, b.catalog_id, b.created_at, b.created_by
    FROM profile_badges b LEFT JOIN badge_catalog c ON c.id = b.catalog_id
    WHERE b.email = ? ORDER BY COALESCE(b.position, b.id), b.id`),
  countGiven: db.prepare("SELECT COUNT(*) AS count FROM profile_badges WHERE email = ? AND catalog_id IS NULL"),
  countPicked: db.prepare("SELECT COUNT(*) AS count FROM profile_badges WHERE email = ? AND catalog_id IS NOT NULL"),
  nextPosition: db.prepare("SELECT COALESCE(MAX(COALESCE(position, id)), 0) + 1 AS next FROM profile_badges WHERE email = ?"),
  add: db.prepare(`INSERT INTO profile_badges (email, label, emoji, color, position, catalog_id, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  get: db.prepare(`SELECT b.id, COALESCE(c.label, b.label) AS label, COALESCE(c.emoji, b.emoji) AS emoji, b.catalog_id
    FROM profile_badges b LEFT JOIN badge_catalog c ON c.id = b.catalog_id WHERE b.id = ? AND b.email = ?`),
  hasPicked: db.prepare("SELECT 1 FROM profile_badges WHERE email = ? AND catalog_id = ?"),
  remove: db.prepare("DELETE FROM profile_badges WHERE id = ? AND email = ?"),
  setHidden: db.prepare("UPDATE profile_badges SET hidden = ? WHERE id = ? AND email = ?"),
  setPosition: db.prepare("UPDATE profile_badges SET position = ? WHERE id = ? AND email = ?"),
};

const badgeCatalogStmts = {
  list: db.prepare(`SELECT c.id, c.label, c.emoji, c.color, c.created_at, c.created_by, c.updated_at,
      (SELECT COUNT(*) FROM profile_badges b WHERE b.catalog_id = c.id) AS holders
    FROM badge_catalog c ORDER BY c.label COLLATE NOCASE, c.id`),
  get: db.prepare("SELECT id, label, emoji, color FROM badge_catalog WHERE id = ?"),
  findLabel: db.prepare("SELECT id FROM badge_catalog WHERE label = ? COLLATE NOCASE"),
  add: db.prepare("INSERT INTO badge_catalog (label, emoji, color, created_at, created_by) VALUES (?, ?, ?, ?, ?)"),
  update: db.prepare("UPDATE badge_catalog SET label = ?, emoji = ?, color = ?, updated_at = ? WHERE id = ?"),
  holders: db.prepare("SELECT DISTINCT email FROM profile_badges WHERE catalog_id = ?"),
  removeHeld: db.prepare("DELETE FROM profile_badges WHERE catalog_id = ?"),
  remove: db.prepare("DELETE FROM badge_catalog WHERE id = ?"),
};

function badgeRow(row) {
  return {
    id: row.id, label: row.label, emoji: row.emoji, color: row.color || "", hidden: !!row.hidden,
    catalogId: row.catalog_id ?? null, source: row.catalog_id == null ? "staff" : "self",
    createdAt: row.created_at, createdBy: row.created_by,
  };
}

export function getProfileBadges(email) {
  return profileBadgeStmts.list.all(email).map(badgeRow);
}

export function countGivenProfileBadges(email) {
  return profileBadgeStmts.countGiven.get(email).count;
}

export function countPickedProfileBadges(email) {
  return profileBadgeStmts.countPicked.get(email).count;
}

export function addProfileBadge(email, { label, emoji, color = "" }, createdBy) {
  const position = profileBadgeStmts.nextPosition.get(email).next;
  return Number(profileBadgeStmts.add.run(email, label, emoji, color, position, null, Date.now(), createdBy).lastInsertRowid);
}

export const pickCatalogBadge = db.transaction((email, catalogId) => {
  const entry = badgeCatalogStmts.get.get(catalogId);
  if (!entry) return { error: "missing" };
  if (profileBadgeStmts.hasPicked.get(email, catalogId)) return { error: "duplicate" };
  const position = profileBadgeStmts.nextPosition.get(email).next;
  const id = Number(profileBadgeStmts.add.run(email, entry.label, entry.emoji, entry.color, position, catalogId, Date.now(), email).lastInsertRowid);
  return { id };
});

export function getProfileBadge(email, id) {
  const row = profileBadgeStmts.get.get(id, email);
  return row ? { id: row.id, label: row.label, emoji: row.emoji, catalogId: row.catalog_id ?? null } : null;
}

export function removeProfileBadge(email, id) {
  const badge = getProfileBadge(email, id);
  if (!badge) return null;
  profileBadgeStmts.remove.run(id, email);
  return badge;
}

export function setProfileBadgeHidden(email, id, hidden) {
  return profileBadgeStmts.setHidden.run(hidden ? 1 : 0, id, email).changes > 0;
}

export const setProfileBadgeOrder = db.transaction((email, ids) => {
  ids.forEach((id, index) => profileBadgeStmts.setPosition.run(index + 1, id, email));
});

export function listBadgeCatalog() {
  return badgeCatalogStmts.list.all().map(row => ({
    id: row.id, label: row.label, emoji: row.emoji, color: row.color || "", holders: row.holders,
    createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at ?? null,
  }));
}

export function getCatalogBadge(id) {
  const row = badgeCatalogStmts.get.get(id);
  return row ? { id: row.id, label: row.label, emoji: row.emoji, color: row.color || "" } : null;
}

export function catalogLabelTaken(label, exceptId = null) {
  const row = badgeCatalogStmts.findLabel.get(label);
  return !!row && row.id !== exceptId;
}

export function addCatalogBadge({ label, emoji, color }, createdBy) {
  return Number(badgeCatalogStmts.add.run(label, emoji, color, Date.now(), createdBy).lastInsertRowid);
}

export function updateCatalogBadge(id, { label, emoji, color }) {
  if (!badgeCatalogStmts.update.run(label, emoji, color, Date.now(), id).changes) return null;
  return badgeCatalogStmts.holders.all(id).map(row => row.email);
}

export const deleteCatalogBadge = db.transaction(id => {
  const entry = getCatalogBadge(id);
  if (!entry) return null;
  const holders = badgeCatalogStmts.holders.all(id).map(row => row.email);
  badgeCatalogStmts.removeHeld.run(id);
  badgeCatalogStmts.remove.run(id);
  return { entry, holders };
});

export function clearCustomStatus(email) {
  stmts.clearCustomStatus.run(email);
}

export function clearExpiredCustomStatuses(now) {
  return stmts.clearExpiredCustomStatuses.all(now).map(row => row.email);
}

export function setProfileNameplate(email, nameplate) {
  stmts.setProfileNameplate.run(email, nameplate);
}

export function setProfileAvatarRing(email, avatarRing) {
  stmts.setProfileAvatarRing.run(email, avatarRing);
}

export function setProfileBio(email, bio) {
  stmts.setProfileBio.run(email, bio);
}

export function setProfileStatus(email, status) {
  stmts.setProfileStatus.run(email, status);
}

export function setProfilePronouns(email, pronouns) {
  stmts.setProfilePronouns.run(email, pronouns);
}

export function setLastSeen(email) {
  stmts.setLastSeen.run(email, Date.now());
}

export function getDbStats() {
  const totalRow = stmts.getTotalMessages.get();
  return {
    users: stmts.countUsers.get().n,
    messages: totalRow
      ? parseInt(totalRow.value, 10)
      : stmts.countMessages.get().n,
    emoji: stmts.countEmoji.get().n,
  };
}

export function getActivityStats(since) {
  return {
    channels: stmts.countChannels.get().n,
    reactions: stmts.countReactions.get().n,
    polls: stmts.countPolls.get().n,
    hourly: stmts.hourlyMessages.all(since),
  };
}

export function getRecentUsers(cutoffMs) {
  return stmts.getRecentUsers.all(cutoffMs);
}

export function getRole(email) {
  return stmts.getRole.get(email)?.role ?? 'user';
}

export function addActionLog({
  occurredAt = Date.now(),
  actorEmail,
  actorUsername = null,
  actorRole,
  action,
  category,
  target = null,
  outcome = 'success',
  details = {},
}) {
  if (!actorEmail || !action || !category) return null;
  const inputDetails = details && typeof details === 'object' && !Array.isArray(details)
    ? details
    : {};
  const safeDetails = {};
  for (const [key, value] of Object.entries(inputDetails).slice(0, 20)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key)) continue;
    if (typeof value === 'string') safeDetails[key] = value.slice(0, 1000);
    else if (typeof value === 'number' && Number.isFinite(value)) safeDetails[key] = value;
    else if (typeof value === 'boolean' || value === null) safeDetails[key] = value;
  }
  let detailsJson = '{}';
  try { detailsJson = JSON.stringify(safeDetails); } catch {}
  if (detailsJson.length > 4000) {
    detailsJson = JSON.stringify({ note: 'additional details omitted' });
  }
  return insertActionLogTransaction({
    occurred_at: Number(occurredAt) || Date.now(),
    actor_email: String(actorEmail).slice(0, 320),
    actor_username: actorUsername ? String(actorUsername).slice(0, 80) : null,
    actor_role: String(actorRole || 'user').slice(0, 20),
    action: String(action).slice(0, 80),
    category: String(category).slice(0, 32),
    target: target ? String(target).slice(0, 320) : null,
    outcome: ['success', 'failed', 'denied'].includes(outcome) ? outcome : 'failed',
    details_json: detailsJson,
  });
}

export function getActionLogs({
  page = 1,
  pageSize = 50,
  search = '',
  category = '',
  from = null,
  to = null,
} = {}) {
  const conditions = [];
  const values = [];
  const normalizedSearch = String(search).trim().slice(0, 100);
  if (normalizedSearch) {
    const pattern = `%${normalizedSearch}%`;
    conditions.push(`(
      actor_email LIKE ? COLLATE NOCASE OR
      actor_username LIKE ? COLLATE NOCASE OR
      action LIKE ? COLLATE NOCASE OR
      target LIKE ? COLLATE NOCASE OR
      details_json LIKE ? COLLATE NOCASE
    )`);
    values.push(pattern, pattern, pattern, pattern, pattern);
  }
  if (category) {
    conditions.push('category = ?');
    values.push(String(category).slice(0, 32));
  }
  if (Number.isFinite(from)) {
    conditions.push('occurred_at >= ?');
    values.push(from);
  }
  if (Number.isFinite(to)) {
    conditions.push('occurred_at < ?');
    values.push(to);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(50, Math.max(1, Math.floor(Number(pageSize) || 50)));
  const total = db.prepare(`SELECT COUNT(*) AS count FROM action_logs ${where}`).get(...values).count;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const currentPage = Math.min(safePage, totalPages);
  const records = db.prepare(`
    SELECT id, occurred_at, actor_email, actor_username, actor_role,
           action, category, target, outcome, details_json
    FROM action_logs ${where}
    ORDER BY occurred_at DESC, id DESC
    LIMIT ? OFFSET ?
  `).all(...values, safePageSize, (currentPage - 1) * safePageSize).map(row => {
    let details = {};
    try { details = JSON.parse(row.details_json || '{}'); } catch {}
    return {
      id: row.id,
      occurredAt: row.occurred_at,
      actorEmail: row.actor_email,
      actorUsername: row.actor_username,
      actorRole: row.actor_role,
      action: row.action,
      category: row.category,
      target: row.target,
      outcome: row.outcome,
      details,
    };
  });
  return { records, total, page: currentPage, pageSize: safePageSize };
}

function mapReportRow(row) {
  if (!row) return null;
  let snapshot = {};
  try { snapshot = JSON.parse(row.snapshot_json || '{}'); } catch {}
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status,
    targetType: row.target_type,
    targetKey: row.target_key,
    targetUsername: row.target_username,
    targetEmail: row.target_email,
    reporterEmail: row.reporter_email,
    reporterUsername: row.reporter_username,
    reporterRole: row.reporter_role,
    reason: row.reason,
    note: row.note,
    snapshot,
  };
}

export function createReport(report) {
  const result = db.prepare(`
    INSERT INTO reports (
      created_at, updated_at, status, target_type, target_key, target_username,
      target_email, reporter_email, reporter_username, reporter_role, reason,
      note, snapshot_json
    ) VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    report.createdAt,
    report.createdAt,
    report.targetType,
    report.targetKey,
    report.targetUsername ?? null,
    report.targetEmail ?? null,
    report.reporterEmail,
    report.reporterUsername ?? null,
    report.reporterRole ?? 'user',
    report.reason,
    report.note ?? '',
    JSON.stringify(report.snapshot ?? {}),
  );
  return Number(result.lastInsertRowid);
}

export function hasOpenReport(reporterEmail, targetType, targetKey) {
  return !!db.prepare(`
    SELECT 1 FROM reports
    WHERE reporter_email = ? AND target_type = ? AND target_key = ? AND status = 'open'
    LIMIT 1
  `).get(reporterEmail, targetType, targetKey);
}

export function getOpenReportCount() {
  return db.prepare("SELECT COUNT(*) AS count FROM reports WHERE status = 'open'").get().count;
}

export function getReportStats() {
  return db.prepare(`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS open,
      COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0) AS resolved,
      COALESCE(SUM(CASE WHEN status = 'dismissed' THEN 1 ELSE 0 END), 0) AS dismissed
    FROM reports
  `).get();
}

export function getReports({ page = 1, pageSize = 50, status = 'open', search = '' } = {}) {
  const conditions = [];
  const values = [];
  if (status && status !== 'all') {
    conditions.push('status = ?');
    values.push(status);
  }
  const normalizedSearch = String(search).trim().slice(0, 100);
  if (normalizedSearch) {
    const pattern = `%${normalizedSearch}%`;
    conditions.push(`(
      CAST(id AS TEXT) LIKE ? OR
      target_username LIKE ? COLLATE NOCASE OR
      target_email LIKE ? COLLATE NOCASE OR
      reporter_username LIKE ? COLLATE NOCASE OR
      reporter_email LIKE ? COLLATE NOCASE OR
      reason LIKE ? COLLATE NOCASE OR
      note LIKE ? COLLATE NOCASE OR
      snapshot_json LIKE ? COLLATE NOCASE OR
      EXISTS (
        SELECT 1 FROM report_notes rn
        WHERE rn.report_id = reports.id AND rn.note LIKE ? COLLATE NOCASE
      )
    )`);
    values.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(50, Math.max(1, Math.floor(Number(pageSize) || 50)));
  const total = db.prepare(`SELECT COUNT(*) AS count FROM reports ${where}`).get(...values).count;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const currentPage = Math.min(safePage, totalPages);
  const records = db.prepare(`
    SELECT id, created_at, updated_at, status, target_type, target_key,
           target_username, target_email, reporter_email, reporter_username,
           reporter_role, reason, note
    FROM reports ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT ? OFFSET ?
  `).all(...values, safePageSize, (currentPage - 1) * safePageSize).map(row => ({
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status,
    targetType: row.target_type,
    targetKey: row.target_key,
    targetUsername: row.target_username,
    targetEmail: row.target_email,
    reporterEmail: row.reporter_email,
    reporterUsername: row.reporter_username,
    reporterRole: row.reporter_role,
    reason: row.reason,
    note: row.note,
  }));
  return { records, total, page: currentPage, pageSize: safePageSize, totalPages };
}

export function getReportById(id) {
  const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
  if (!row) return null;
  const report = mapReportRow(row);
  report.internalNotes = db.prepare(`
    SELECT id, occurred_at, actor_email, actor_username, actor_role, note
    FROM report_notes WHERE report_id = ? ORDER BY occurred_at ASC, id ASC
  `).all(id).map(note => ({
    id: note.id,
    occurredAt: note.occurred_at,
    actorEmail: note.actor_email,
    actorUsername: note.actor_username,
    actorRole: note.actor_role,
    note: note.note,
  }));
  return report;
}

export function addReportNote(reportId, note) {
  const occurredAt = Date.now();
  return db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO report_notes (report_id, occurred_at, actor_email, actor_username, actor_role, note)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(reportId, occurredAt, note.actorEmail, note.actorUsername ?? null, note.actorRole, note.note);
    db.prepare('UPDATE reports SET updated_at = ? WHERE id = ?').run(occurredAt, reportId);
    return { id: Number(result.lastInsertRowid), occurredAt };
  })();
}

export function updateReportStatus(reportId, status) {
  return db.transaction(() => {
    const current = db.prepare('SELECT status FROM reports WHERE id = ?').get(reportId);
    if (!current) return null;
    const updatedAt = Date.now();
    db.prepare('UPDATE reports SET status = ?, updated_at = ? WHERE id = ?').run(status, updatedAt, reportId);
    return { previousStatus: current.status, updatedAt };
  })();
}

export function deleteReport(reportId) {
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId);
    if (!row) return null;
    db.prepare('DELETE FROM report_notes WHERE report_id = ?').run(reportId);
    db.prepare('DELETE FROM reports WHERE id = ?').run(reportId);
    return mapReportRow(row);
  })();
}

export function setRole(email, role) {
  stmts.setRole.run(email, role);
}

// hidden users

export function isHidden(email) {
  return !!stmts.isHidden.get(email)
}

export function getHiddenUsers() {
  return stmts.getHiddenUsers.all().map(row => row.email.toLowerCase())
}

export function setHidden(email) {
  stmts.setHidden.run(String(email).trim().toLowerCase())
}

export function removeHidden(email) {
  stmts.removeHidden.run(String(email).trim().toLowerCase())
}

// ─── Migration from legacy files ─────────────────────────────────────────────

export async function migrateFromFiles() {
  if (getSetting("migrated_from_files") === "1") return;
  const migrated = [];

  async function tryJSON(path) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      return null;
    }
  }
  async function tryText(path) {
    try {
      return await readFile(path, "utf8");
    } catch {
      return null;
    }
  }

  if (existsSync("history.json")) {
    const data = await tryJSON("history.json");
    if (Array.isArray(data) && data.length) {
      const insert = db.transaction(() => {
        for (const m of data) {
          try {
            stmts.insertMessage.run({
              id: m.id ?? crypto.randomUUID(),
              username: m.username ?? null,
              text: m.text ?? null,
              image: m.image ?? null,
              owner_email: m.ownerEmail ?? null,
              time: m.time ?? Date.now(),
              is_token: m.isToken ? 1 : 0,
              color: m.color ?? null,
              system: m.system ? 1 : 0,
            });
          } catch {}
        }
      });
      insert();
      migrated.push("history.json");
    }
  }



  if (existsSync("colors.json")) {
    const data = await tryJSON("colors.json");
    if (data && typeof data === "object") {
      const insert = db.transaction(() => {
        for (const [email, color] of Object.entries(data)) {
          try {
            stmts.setColor.run(email, color);
          } catch {}
        }
      });
      insert();
      migrated.push("colors.json");
    }
  }

  if (existsSync("mutes.json")) {
    const data = await tryJSON("mutes.json");
    if (data && typeof data === "object") {
      const insert = db.transaction(() => {
        for (const [email, m] of Object.entries(data)) {
          try {
            stmts.setMute.run({
              email,
              reason: m.reason ?? null,
              until: m.until ?? null,
            });
          } catch {}
        }
      });
      insert();
      migrated.push("mutes.json");
    }
  }

  if (existsSync("strikes.json")) {
    const data = await tryJSON("strikes.json");
    if (data && typeof data === "object") {
      const insert = db.transaction(() => {
        for (const [email, count] of Object.entries(data)) {
          try {
            stmts.setStrikes.run(email, count);
          } catch {}
        }
      });
      insert();
      migrated.push("strikes.json");
    }
  }

  if (existsSync("banreasons.json")) {
    const reasons = (await tryJSON("banreasons.json")) ?? {};
    if (existsSync("bans.txt")) {
      const data = await tryText("bans.txt");
      if (data) {
        const insert = db.transaction(() => {
          for (const email of data.split("\n").filter(Boolean)) {
            try {
              stmts.addBan.run(email, reasons[email] ?? null);
            } catch {}
          }
        });
        insert();
        migrated.push("bans.txt", "banreasons.json");
      }
    }
  }

  if (existsSync("ipbans.txt")) {
    const data = await tryText("ipbans.txt");
    if (data) {
      const insert = db.transaction(() => {
        for (const ip of data.split("\n").filter(Boolean)) {
          try {
            stmts.addIpBan.run(ip);
          } catch {}
        }
      });
      insert();
      migrated.push("ipbans.txt");
    }
  }

  if (existsSync("maintenance.json")) {
    const data = await tryJSON("maintenance.json");
    if (data) {
      if (data.maintenance !== undefined)
        setSetting("maintenance", data.maintenance ? "1" : "0");
      if (data.reason !== undefined)
        setSetting("maintenance_reason", data.reason);
      migrated.push("maintenance.json");
    }
  }

  setSetting("migrated_from_files", "1");
  if (migrated.length) {
    console.log(`migrated from legacy files: ${migrated.join(", ")}`);
  }
}


// Separate storage prevents public history queries and channel reply joins from
// ever including private messages.
export function createDmStore(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS dm_conversations (
      id TEXT PRIMARY KEY, participant_a TEXT NOT NULL, participant_b TEXT NOT NULL,
      created_at INTEGER NOT NULL, latest_seq INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, UNIQUE(participant_a, participant_b),
      CHECK(participant_a < participant_b)
    );
    CREATE TABLE IF NOT EXISTS dm_reads (
      conversation_id TEXT NOT NULL, email TEXT NOT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(conversation_id, email)
    );
    CREATE TABLE IF NOT EXISTS dm_messages (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL,
      owner_email TEXT NOT NULL, time INTEGER NOT NULL, payload_json TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0, UNIQUE(conversation_id, seq)
    );
    CREATE TABLE IF NOT EXISTS dm_blocks (
      blocker TEXT NOT NULL, blocked TEXT NOT NULL, PRIMARY KEY(blocker, blocked),
      CHECK(blocker <> blocked)
    );
    CREATE TABLE IF NOT EXISTS dm_attachments (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, uploader TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE, filename TEXT NOT NULL, mime TEXT NOT NULL,
      size INTEGER NOT NULL, message_id TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS dm_messages_history_idx ON dm_messages(conversation_id, seq);
  `);
  const getConversation = id => database.prepare('SELECT * FROM dm_conversations WHERE id = ?').get(id);
  const rawMessage = id => database.prepare('SELECT * FROM dm_messages WHERE id = ? AND deleted = 0').get(id);
  const unpack = row => row ? { ...JSON.parse(row.payload_json), id: row.id,
    conversationId: row.conversation_id, seq: row.seq, ownerEmail: row.owner_email, time: row.time } : null;
  return {
    getConversation,
    open(id, a, b) {
      const [first, second] = [a, b].sort();
      database.prepare(`INSERT OR IGNORE INTO dm_conversations
        (id, participant_a, participant_b, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
        .run(id, first, second, Date.now(), Date.now());
      return database.prepare('SELECT * FROM dm_conversations WHERE participant_a = ? AND participant_b = ?').get(first, second);
    },
    list(email) {
      return database.prepare(`SELECT c.*, COALESCE(r.last_read_seq, 0) AS last_read_seq,
        (SELECT COUNT(*) FROM dm_messages m WHERE m.conversation_id = c.id AND m.deleted = 0
          AND m.owner_email <> ? AND m.seq > COALESCE(r.last_read_seq, 0)) AS unread
        FROM dm_conversations c LEFT JOIN dm_reads r ON r.conversation_id = c.id AND r.email = ?
        WHERE c.participant_a = ? OR c.participant_b = ? ORDER BY c.updated_at DESC, c.id`)
        .all(email, email, email, email);
    },
    history(id) {
      return database.prepare(`SELECT * FROM (SELECT * FROM dm_messages WHERE conversation_id = ?
        AND deleted = 0 ORDER BY seq DESC LIMIT 100) ORDER BY seq`).all(id).map(unpack);
    },
    getMessage: id => unpack(rawMessage(id)),
    addMessage(conversationId, email, id, payload, attachmentId = null) {
      return database.transaction(() => {
        database.prepare('UPDATE dm_conversations SET latest_seq = latest_seq + 1, updated_at = ? WHERE id = ?')
          .run(Date.now(), conversationId);
        const seq = getConversation(conversationId).latest_seq;
        database.prepare(`INSERT INTO dm_messages (id, conversation_id, seq, owner_email, time, payload_json)
          VALUES (?, ?, ?, ?, ?, ?)`).run(id, conversationId, seq, email, Date.now(), JSON.stringify(payload));
        if (attachmentId) {
          const result = database.prepare(`UPDATE dm_attachments SET message_id = ? WHERE id = ?
            AND conversation_id = ? AND uploader = ? AND message_id IS NULL`).run(id, attachmentId, conversationId, email);
          if (!result.changes) throw new Error('attachment unavailable');
        }
        return unpack(rawMessage(id));
      })();
    },
    deleteMessage(id) { database.prepare('UPDATE dm_messages SET deleted = 1, payload_json = ? WHERE id = ?').run('{}', id); },
    markRead(id, email, seq) {
      database.prepare(`INSERT INTO dm_reads (conversation_id, email, last_read_seq) VALUES (?, ?, ?)
        ON CONFLICT(conversation_id, email) DO UPDATE SET last_read_seq = MAX(last_read_seq, excluded.last_read_seq)`)
        .run(id, email, seq);
    },
    hasBlock(a, b) { return !!database.prepare('SELECT 1 FROM dm_blocks WHERE blocker = ? AND blocked = ?').get(a, b); },
    setBlock(a, b, blocked) {
      if (blocked) database.prepare('INSERT OR IGNORE INTO dm_blocks VALUES (?, ?)').run(a, b);
      else database.prepare('DELETE FROM dm_blocks WHERE blocker = ? AND blocked = ?').run(a, b);
    },
    addAttachment(file) {
      database.prepare(`INSERT INTO dm_attachments (id, conversation_id, uploader, object_key, filename, mime, size)
        VALUES (@id, @conversationId, @uploader, @key, @filename, @mime, @size)`).run(file);
    },
    getAttachment: id => database.prepare('SELECT * FROM dm_attachments WHERE id = ?').get(id),
    context(message) {
      const before = database.prepare(`SELECT * FROM dm_messages WHERE conversation_id = ? AND deleted = 0
        AND seq < ? ORDER BY seq DESC LIMIT 3`).all(message.conversationId, message.seq).reverse();
      const after = database.prepare(`SELECT * FROM dm_messages WHERE conversation_id = ? AND deleted = 0
        AND seq > ? ORDER BY seq LIMIT 3`).all(message.conversationId, message.seq);
      return [...before.map(unpack), message, ...after.map(unpack)];
    },
  };
}
export const dmStore = createDmStore(db);
export const pcStore = createPrivateChannelStore(db);

export function deleteSessionsByClerkId(clerkSessionId) {
  db.prepare('DELETE FROM sessions WHERE clerk_session_id = ?').run(clerkSessionId);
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
export function saveVerificationNotification(email, notification) {
  db.prepare(`INSERT INTO verification_notifications (id,email,message,type,celebrate,created_at)
    VALUES (?,?,?,?,?,?)`).run(notification.id, email, notification.message, notification.type,
      notification.celebrate ? 1 : 0, notification.createdAt);
}
export function getVerificationNotifications(email) {
  return db.prepare(`SELECT id,message,type,celebrate,created_at FROM verification_notifications
    WHERE email = ? ORDER BY created_at,id`).all(email).map(row => ({ id: row.id, message: row.message,
      type: row.type, celebrate: !!row.celebrate, createdAt: row.created_at }));
}
export function dismissVerificationNotification(email, id) {
  db.prepare('DELETE FROM verification_notifications WHERE email = ? AND id = ?').run(email, id);
}

export function getUserSettings(email) {
  const row = db.prepare("SELECT dm_privacy, show_last_seen, mcp_enabled, badge_display, allow_channel_invites FROM user_settings WHERE email = ?").get(email);
  return {
    dmPrivacy: row?.dm_privacy ?? "everyone",
    showLastSeen: row ? !!row.show_last_seen : true,
    mcpEnabled: !!row?.mcp_enabled,
    badgeDisplay: row?.badge_display ?? null,
    allowChannelInvites: row ? !!row.allow_channel_invites : true,
  };
}

function parseJsonColumn(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value) ?? fallback;
  } catch {
    return fallback;
  }
}

export function getBackgroundSettings(email) {
  const row = db.prepare("SELECT background, background_strength, saved_backgrounds FROM user_settings WHERE email = ?").get(email);
  const saved = parseJsonColumn(row?.saved_backgrounds, []);
  return {
    background: parseJsonColumn(row?.background, null),
    strength: row?.background_strength ?? 70,
    saved: Array.isArray(saved) ? saved : [],
  };
}

export function setBackground(email, background) {
  db.prepare(`INSERT INTO user_settings (email, background) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET background = excluded.background`).run(email, background ? JSON.stringify(background) : null);
}

export function setBackgroundStrength(email, strength) {
  db.prepare(`INSERT INTO user_settings (email, background_strength) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET background_strength = excluded.background_strength`).run(email, strength);
}

export function setSavedBackgrounds(email, saved) {
  db.prepare(`INSERT INTO user_settings (email, saved_backgrounds) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET saved_backgrounds = excluded.saved_backgrounds`).run(email, JSON.stringify(saved));
}

export function getKeywords(email) {
  const row = db.prepare("SELECT keywords FROM user_settings WHERE email = ?").get(email);
  const keywords = parseJsonColumn(row?.keywords, []);
  return Array.isArray(keywords) ? keywords : [];
}

export function setKeywords(email, keywords) {
  db.prepare(`INSERT INTO user_settings (email, keywords) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET keywords = excluded.keywords`).run(email, JSON.stringify(keywords));
}

export function getPreferences(email) {
  const row = db.prepare("SELECT preferences FROM user_settings WHERE email = ?").get(email);
  return parseJsonColumn(row?.preferences, null);
}

export function setPreferences(email, preferences) {
  db.prepare(`INSERT INTO user_settings (email, preferences) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET preferences = excluded.preferences`).run(email, JSON.stringify(preferences));
}

export function setBadgeDisplay(email, display) {
  db.prepare(`INSERT INTO user_settings (email, badge_display) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET badge_display = excluded.badge_display`).run(email, display);
}

export function setUserSettings(email, { dmPrivacy, showLastSeen, mcpEnabled, allowChannelInvites }) {
  const current = getUserSettings(email);
  db.prepare(`INSERT INTO user_settings (email, dm_privacy, show_last_seen, mcp_enabled, allow_channel_invites) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET dm_privacy = excluded.dm_privacy, show_last_seen = excluded.show_last_seen,
      mcp_enabled = excluded.mcp_enabled, allow_channel_invites = excluded.allow_channel_invites`)
    .run(email, dmPrivacy ?? current.dmPrivacy, (showLastSeen ?? current.showLastSeen) ? 1 : 0, (mcpEnabled ?? current.mcpEnabled) ? 1 : 0,
      (allowChannelInvites ?? current.allowChannelInvites) ? 1 : 0);
}

export function recordMcpUse(email, clientId, clientName) {
  const now = Date.now();
  db.prepare(`INSERT INTO mcp_connections (email, client_id, client_name, first_used_at, last_used_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email, client_id) DO UPDATE SET last_used_at = excluded.last_used_at,
      client_name = COALESCE(excluded.client_name, mcp_connections.client_name)`)
    .run(email, clientId, clientName ?? null, now, now);
}

export function getMcpConnection(email, clientId) {
  return db.prepare("SELECT * FROM mcp_connections WHERE email = ? AND client_id = ?").get(email, clientId) ?? null;
}

export function listMcpConnections(email) {
  return db.prepare("SELECT client_id, client_name, first_used_at, last_used_at, revoked FROM mcp_connections WHERE email = ? ORDER BY last_used_at DESC")
    .all(email).map((row) => ({
      clientId: row.client_id,
      name: row.client_name,
      firstUsedAt: row.first_used_at,
      lastUsedAt: row.last_used_at,
      revoked: !!row.revoked,
    }));
}

export function setMcpConnectionRevoked(email, clientId, revoked) {
  return db.prepare("UPDATE mcp_connections SET revoked = ? WHERE email = ? AND client_id = ?")
    .run(revoked ? 1 : 0, email, clientId).changes > 0;
}

export function getChannelMessages(channel, { before = null, limit = 50 } = {}) {
  const rows = db.prepare(`SELECT id, username, text, image, owner_email, time, channel, reply_to, via, edited_at
    FROM messages WHERE channel = ? AND COALESCE(system, 0) = 0 AND (? IS NULL OR time < ?)
    ORDER BY time DESC LIMIT ?`).all(channel, before, before, limit);
  return rows.reverse();
}

export function searchMessages(query, { channel = null, limit = 25, viewerEmail = null } = {}) {
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db.prepare(`SELECT id, username, text, image, owner_email, time, channel, reply_to, via, edited_at
    FROM messages WHERE COALESCE(system, 0) = 0 AND text LIKE ? ESCAPE '\\' AND (? IS NULL OR channel = ?)
      AND (? IS NULL OR owner_email IS NULL
        OR owner_email NOT IN (SELECT blocked FROM dm_blocks WHERE blocker = ?))
    ORDER BY time DESC LIMIT ?`).all(pattern, channel, channel, viewerEmail, viewerEmail, limit);
}

export function exportUserData(email) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const nameOf = other => one("SELECT username FROM usernames WHERE email = ?", other)?.username ?? "deleted user";
  const profile = one("SELECT * FROM profiles WHERE email = ?", email) ?? {};
  const conversations = all("SELECT * FROM dm_conversations WHERE participant_a = ? OR participant_b = ? ORDER BY created_at", email, email);
  return {
    exportedAt: new Date().toISOString(),
    account: {
      email,
      username: one("SELECT username FROM usernames WHERE email = ?", email)?.username ?? null,
      role: one("SELECT role FROM roles WHERE email = ?", email)?.role ?? "user",
      verified: !!one("SELECT 1 FROM verified_users WHERE email = ?", email),
      redVerified: !!one("SELECT 1 FROM red_verified_users WHERE email = ?", email),
      avatar: one("SELECT url FROM avatars WHERE email = ?", email)?.url ?? null,
      nameColor: one("SELECT color FROM colors WHERE email = ?", email)?.color ?? null,
      bio: profile.bio ?? "",
      pronouns: profile.pronouns ?? "",
      status: profile.status ?? "",
      lastSeen: profile.last_seen ? new Date(profile.last_seen).toISOString() : null,
      banner: {
        url: profile.banner_url ?? null,
        focusX: profile.banner_focus_x ?? null,
        focusY: profile.banner_focus_y ?? null,
      },
      theme: {
        top: profile.theme_top ?? null,
        bottom: profile.theme_bottom ?? null,
        preset: profile.theme_preset ?? null,
      },
      nameplate: profile.nameplate ?? null,
      avatarRing: profile.avatar_ring ?? null,
      customStatus: {
        emoji: profile.custom_status_emoji ?? null,
        text: profile.custom_status_text ?? null,
        expires: profile.custom_status_expires ? new Date(profile.custom_status_expires).toISOString() : null,
      },
    },
    privacy: getUserSettings(email),
    preferences: getPreferences(email),
    channelMessages: all(`SELECT id, channel, time, text, image, reply_to FROM messages
      WHERE owner_email = ? AND COALESCE(system, 0) = 0 ORDER BY time`, email).map(m => ({
      id: m.id, channel: m.channel, sentAt: new Date(m.time).toISOString(),
      text: m.text, image: m.image, replyTo: m.reply_to,
    })),
    reactions: all(`SELECT message_id, emoji, created_at FROM message_reactions WHERE email = ? ORDER BY created_at`, email)
      .map(r => ({ messageId: r.message_id, emoji: r.emoji, reactedAt: new Date(r.created_at).toISOString() })),
    directMessages: conversations.map(c => {
      const other = c.participant_a === email ? c.participant_b : c.participant_a;
      return {
        with: nameOf(other),
        startedAt: new Date(c.created_at).toISOString(),
        messages: all(`SELECT owner_email, time, payload_json FROM dm_messages
          WHERE conversation_id = ? AND deleted = 0 ORDER BY seq`, c.id).map(m => {
          const payload = JSON.parse(m.payload_json);
          return {
            from: m.owner_email === email ? "you" : nameOf(other),
            sentAt: new Date(m.time).toISOString(),
            text: payload.text ?? "",
            image: payload.image ?? null,
          };
        }),
      };
    }),
    blockedUsers: all("SELECT blocked FROM dm_blocks WHERE blocker = ?", email).map(r => nameOf(r.blocked)),
  };
}

export function deleteUserData(email) {
  db.transaction(() => {
    db.prepare(`UPDATE messages SET username = 'deleted user', owner_email = NULL, avatar_url = NULL,
      color = NULL, is_verified = 0, is_token = 0 WHERE owner_email = ?`).run(email);
    db.prepare("UPDATE messages SET pinned_by = NULL WHERE pinned_by = ?").run(email);
    db.prepare("DELETE FROM message_edits WHERE editor_email = ?").run(email);
    for (const row of db.prepare("SELECT id, payload_json FROM dm_messages WHERE owner_email = ? AND deleted = 0").all(email)) {
      const payload = JSON.parse(row.payload_json);
      Object.assign(payload, { username: "deleted user", avatar: null, color: null,
        isToken: false, verified: false, redVerified: false });
      db.prepare("UPDATE dm_messages SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), row.id);
    }
    const pcOwner = `deleted:${randomUUID()}`;
    for (const row of db.prepare("SELECT id, payload_json FROM pc_messages WHERE owner_email = ? AND deleted = 0").all(email)) {
      const payload = JSON.parse(row.payload_json);
      if (!payload.system) {
        Object.assign(payload, { username: "deleted user", avatar: null, color: null,
          isToken: false, verified: false, redVerified: false });
      }
      db.prepare("UPDATE pc_messages SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), row.id);
    }
    db.prepare("UPDATE pc_messages SET owner_email = ? WHERE owner_email = ?").run(pcOwner, email);
    db.prepare("DELETE FROM pc_reactions WHERE email = ?").run(email);
    db.prepare("DELETE FROM pc_reads WHERE email = ?").run(email);
    for (const table of ["message_reactions", "profiles", "usernames", "handles", "handle_history", "avatars", "colors", "verified_users",
      "red_verified_users", "roles", "hidden_users", "strikes", "sessions", "user_settings",
      "verification_notifications", "dm_reads", "mcp_connections"]) {
      db.prepare(`DELETE FROM ${table} WHERE email = ?`).run(email);
    }
    db.prepare("DELETE FROM dm_blocks WHERE blocker = ? OR blocked = ?").run(email, email);
  })();
}

seedHandles();
