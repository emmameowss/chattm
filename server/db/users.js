import { deriveHandle, normalizeHandle } from "../lib/handles.js";
import { db } from "./connection.js";

export const stmts = {
  getColor: db.prepare(`SELECT color FROM colors WHERE email = ?`),
  setColor: db.prepare(
    `INSERT OR REPLACE INTO colors (email, color) VALUES (?, ?)`,
  ),
  deleteColor: db.prepare(`DELETE FROM colors WHERE email = ?`),

  // Mutes,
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

  // Avatars,
  getAvatar: db.prepare(`SELECT url FROM avatars WHERE email = ?`),
  setAvatar: db.prepare(
    `INSERT OR REPLACE INTO avatars (email, url) VALUES (?, ?)`,
  ),
  deleteAvatar: db.prepare(`DELETE FROM avatars WHERE email = ?`),

  // Custom emoji,
  isVerified: db.prepare(`SELECT 1 FROM verified_users WHERE email = ?`),
  setVerified: db.prepare(
    `INSERT OR IGNORE INTO verified_users (email) VALUES (?)`,
  ),
  removeVerified: db.prepare(`DELETE FROM verified_users WHERE email = ?`),

  // Red verified users,
  isRedVerified: db.prepare(`SELECT 1 FROM red_verified_users WHERE email = ?`),
  setRedVerified: db.prepare(
    `INSERT OR IGNORE INTO red_verified_users (email) VALUES (?)`,
  ),
  removeRedVerified: db.prepare(
    `DELETE FROM red_verified_users WHERE email = ?`,
  ),

  // Stats,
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

  // roles,
  getRole: db.prepare(`SELECT role FROM roles WHERE email = ?`),
  setRole: db.prepare(`INSERT OR REPLACE INTO roles (email, role) VALUES (?, ?)`),

  // hidden_users
};

export function getColor(email) {
  return stmts.getColor.get(email)?.color ?? null;
}

export function setColor(email, color) {
  stmts.setColor.run(email, color);
}

export function deleteColor(email) {
  stmts.deleteColor.run(email);
}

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

export function getAvatar(email) {
  return stmts.getAvatar.get(email)?.url ?? null;
}

export function setAvatar(email, url) {
  stmts.setAvatar.run(email, url);
}

export function deleteAvatar(email) {
  stmts.deleteAvatar.run(email);
}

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

export function setLastSeen(email) {
  stmts.setLastSeen.run(email, Date.now());
}

export function getRecentUsers(cutoffMs) {
  return stmts.getRecentUsers.all(cutoffMs);
}

export function getRole(email) {
  return stmts.getRole.get(email)?.role ?? 'user';
}

export function setRole(email, role) {
  stmts.setRole.run(email, role);
}
