import { db } from "./connection.js";

const stmts = {
  getSetting: db.prepare(`SELECT value FROM settings WHERE key = ?`),
  setSetting: db.prepare(
    `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`,
  ),

  // Usernames
};

export function getSetting(key) {
  return stmts.getSetting.get(key)?.value ?? null;
}

export function setSetting(key, value) {
  stmts.setSetting.run(key, String(value));
}

export function saveVerificationNotification(email, notification) {
  db.prepare(`INSERT INTO verification_notifications (id,email,message,type,celebrate,created_at,reason)
    VALUES (?,?,?,?,?,?,?)`).run(notification.id, email, notification.message, notification.type,
      notification.celebrate ? 1 : 0, notification.createdAt, notification.reason || null);
}

export function getVerificationNotifications(email) {
  return db.prepare(`SELECT id,message,type,celebrate,created_at,reason FROM verification_notifications
    WHERE email = ? ORDER BY created_at,id`).all(email).map(row => ({ id: row.id, message: row.message,
      type: row.type, celebrate: !!row.celebrate, createdAt: row.created_at, reason: row.reason }));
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
