import { db } from "./connection.js";

const stmts = {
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
  )
};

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
