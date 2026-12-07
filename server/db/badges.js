import { db } from "./connection.js";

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
