import { io } from "../context.js";
import { getRole, getProfileBadges, listBadgeCatalog, countGivenProfileBadges, addProfileBadge, removeProfileBadge, countPickedProfileBadges, pickCatalogBadge, getProfileBadge, setProfileBadgeHidden, setProfileBadgeOrder, catalogLabelTaken, addCatalogBadge, getCatalogBadge, updateCatalogBadge, deleteCatalogBadge } from "../db/index.js";
import { actionError } from "../lib/errors.js";
import { validateProfileBadge, validateBadgeOrder } from "../lib/profile.js";
import { normalizeEmail, isValidReactionEmoji } from "../lib/validation.js";
import { ROLE_VALUES } from "./moderation.js";
import { forEachUserSocket } from "./presence.js";
import { announceProfileChange } from "./profiles.js";

const PROFILE_BADGE_LIMIT = 12;

export const PICKED_BADGE_LIMIT = 6;

const BADGE_CATALOG_LIMIT = 100;

function profileBadgeTarget(actorEmail, targetEmail) {
  const actorRole = getRole(actorEmail);
  if (!["admin", "owner"].includes(actorRole)) throw actionError("forbidden", 403);
  if (typeof targetEmail !== "string" || !targetEmail.trim()) throw actionError("email required");
  const target = normalizeEmail(targetEmail);
  if (target !== normalizeEmail(actorEmail) && (ROLE_VALUES[getRole(target)] || 0) >= (ROLE_VALUES[actorRole] || 0)) {
    throw actionError("you can only change badges for users with a lower role", 403);
  }
  return target;
}

function parseBadge(input) {
  try {
    return validateProfileBadge(input, { isValidEmoji: isValidReactionEmoji });
  } catch (error) {
    throw actionError(error.message);
  }
}

export function publicProfileBadges(email) {
  return getProfileBadges(email).filter(badge => !badge.hidden)
    .map(({ id, label, emoji, color }) => ({ id, label, emoji, color }));
}

export function ownBadgeState(email) {
  return {
    badges: getProfileBadges(email).map(({ id, label, emoji, color, hidden, source, catalogId }) =>
      ({ id, label, emoji, color, hidden, source, catalogId })),
    catalog: listBadgeCatalog().map(({ id, label, emoji, color }) => ({ id, label, emoji, color })),
    pickLimit: PICKED_BADGE_LIMIT,
  };
}

function announceBadgeChange(email) {
  const state = ownBadgeState(email);
  forEachUserSocket(email, s => s.emit("myBadges", state));
  announceProfileChange(email);
}

export function addUserProfileBadge(actorEmail, targetEmail, input) {
  const target = profileBadgeTarget(actorEmail, targetEmail);
  const badge = parseBadge(input);
  if (countGivenProfileBadges(target) >= PROFILE_BADGE_LIMIT) throw actionError(`a profile can have at most ${PROFILE_BADGE_LIMIT} staff badges`);
  const id = addProfileBadge(target, badge, actorEmail);
  announceBadgeChange(target);
  return { badge: { id, ...badge }, badges: getProfileBadges(target) };
}

export function removeUserProfileBadge(actorEmail, targetEmail, id) {
  const target = profileBadgeTarget(actorEmail, targetEmail);
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const removed = removeProfileBadge(target, id);
  if (!removed) throw actionError("badge not found", 404);
  announceBadgeChange(target);
  return { badge: removed, badges: getProfileBadges(target) };
}

export function pickOwnCatalogBadge(email, catalogId) {
  if (!Number.isInteger(catalogId)) throw actionError("pick a badge from the list");
  if (countPickedProfileBadges(email) >= PICKED_BADGE_LIMIT) throw actionError(`you can pick at most ${PICKED_BADGE_LIMIT} badges`);
  const result = pickCatalogBadge(email, catalogId);
  if (result.error === "missing") throw actionError("that badge isn't available anymore", 404);
  if (result.error === "duplicate") throw actionError("you already have that badge");
  announceBadgeChange(email);
  return ownBadgeState(email);
}

export function removeOwnCatalogBadge(email, id) {
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const badge = getProfileBadge(email, id);
  if (!badge) throw actionError("badge not found", 404);
  if (badge.catalogId == null) throw actionError("staff badges can be hidden but not removed");
  removeProfileBadge(email, id);
  announceBadgeChange(email);
  return ownBadgeState(email);
}

export function setOwnBadgeHidden(email, id, hidden) {
  if (!Number.isInteger(id) || typeof hidden !== "boolean") throw actionError("invalid badge");
  if (!setProfileBadgeHidden(email, id, hidden)) throw actionError("badge not found", 404);
  announceBadgeChange(email);
  return ownBadgeState(email);
}

export function setOwnBadgeOrder(email, ids) {
  try {
    validateBadgeOrder(ids, getProfileBadges(email).map(badge => badge.id));
  } catch (error) {
    throw actionError(error.message);
  }
  setProfileBadgeOrder(email, ids);
  announceBadgeChange(email);
  return ownBadgeState(email);
}

function catalogAdmin(actorEmail) {
  if (!["admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
}

function broadcastCatalog(holders = []) {
  const catalog = listBadgeCatalog().map(({ id, label, emoji, color }) => ({ id, label, emoji, color }));
  io.emit("badgeCatalog", catalog);
  for (const email of holders) announceBadgeChange(email);
}

export function addCatalogEntry(actorEmail, input) {
  catalogAdmin(actorEmail);
  const badge = parseBadge(input);
  if (catalogLabelTaken(badge.label)) throw actionError("a catalog badge with that label already exists");
  if (listBadgeCatalog().length >= BADGE_CATALOG_LIMIT) throw actionError(`the catalog can hold at most ${BADGE_CATALOG_LIMIT} badges`);
  const id = addCatalogBadge(badge, actorEmail);
  broadcastCatalog();
  return { badge: { id, ...badge }, catalog: listBadgeCatalog() };
}

export function updateCatalogEntry(actorEmail, id, input) {
  catalogAdmin(actorEmail);
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const previous = getCatalogBadge(id);
  if (!previous) throw actionError("badge not found", 404);
  const badge = parseBadge(input);
  if (catalogLabelTaken(badge.label, id)) throw actionError("a catalog badge with that label already exists");
  const holders = updateCatalogBadge(id, badge);
  broadcastCatalog(holders);
  return { previous, badge: { id, ...badge }, catalog: listBadgeCatalog() };
}

export function deleteCatalogEntry(actorEmail, id) {
  catalogAdmin(actorEmail);
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const result = deleteCatalogBadge(id);
  if (!result) throw actionError("badge not found", 404);
  broadcastCatalog(result.holders);
  return { badge: result.entry, removedFrom: result.holders.length, catalog: listBadgeCatalog() };
}
