import { db } from "./connection.js";

export const stmts = {
  getMute: db.prepare(`SELECT * FROM mutes WHERE email = ?`),
  setMute: db.prepare(
    `INSERT OR REPLACE INTO mutes (email, reason, until) VALUES (@email, @reason, @until)`,
  ),
  deleteMute: db.prepare(`DELETE FROM mutes WHERE email = ?`),
  getExpiredMutes: db.prepare(
    `SELECT email FROM mutes WHERE until IS NOT NULL AND until < ?`,
  ),

  // Strikes,
  deleteStrikes: db.prepare(`DELETE FROM strikes WHERE email = ?`),

  // Bans,
  getBan: db.prepare(`SELECT reason, ip FROM bans WHERE email = ?`),
  addBan: db.prepare(
    `INSERT OR REPLACE INTO bans (email, reason, ip) VALUES (?, ?, ?)`,
  ),
  removeBan: db.prepare(`DELETE FROM bans WHERE email = ?`),
  getAllBans: db.prepare(`SELECT email FROM bans`),

  // IP bans,
  getIpBan: db.prepare(`SELECT ip FROM ip_bans WHERE ip = ?`),
  addIpBan: db.prepare(`INSERT OR IGNORE INTO ip_bans (ip) VALUES (?)`),
  removeIpBan: db.prepare(`DELETE FROM ip_bans WHERE ip = ?`),
  getAllIpBans: db.prepare(`SELECT ip FROM ip_bans`),

  // Settings,
  isHidden: db.prepare(`SELECT 1 FROM hidden_users WHERE lower(email) = lower(?)`),
  getHiddenUsers: db.prepare(`SELECT DISTINCT lower(email) AS email FROM hidden_users ORDER BY lower(email)`),
  setHidden: db.prepare(`INSERT OR IGNORE INTO hidden_users (email) VALUES (?)`),
  removeHidden: db.prepare(`DELETE FROM hidden_users WHERE lower(email) = lower(?)`),
  isTwoFactorExempt: db.prepare(`SELECT 1 FROM admin_2fa_exempt WHERE email = ?`),
  setTwoFactorExempt: db.prepare(`INSERT OR IGNORE INTO admin_2fa_exempt (email) VALUES (?)`),
  removeTwoFactorExempt: db.prepare(`DELETE FROM admin_2fa_exempt WHERE email = ?`),

  // Action audit log
};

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

export function deleteStrikes(email) {
  stmts.deleteStrikes.run(email);
}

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

export function isTwoFactorExempt(email) {
  return !!stmts.isTwoFactorExempt.get(String(email).trim().toLowerCase())
}

export function setTwoFactorExempt(email, exempt) {
  const key = String(email).trim().toLowerCase()
  if (exempt) stmts.setTwoFactorExempt.run(key)
  else stmts.removeTwoFactorExempt.run(key)
}
