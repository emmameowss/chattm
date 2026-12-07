import { io } from "../context.js";
import { getRole, addBan, addIpBan, removeIpBan, getBanIp, removeBan, setMute, deleteMute, setHidden, removeHidden, getLastIpByEmail } from "../db/index.js";
import { actionError } from "../lib/errors.js";
import { normalizeEmail } from "../lib/validation.js";
import { privateChannels } from "./instances.js";
import { forEachUserSocket, emitAllUserLists } from "./presence.js";
import { clearCustomStatusFor } from "./profiles.js";

export const ROLE_VALUES = { user: 0, mod: 1, admin: 2, owner: 3 };

function moderationTarget(actorEmail, targetEmail, verb, allowedRoles) {
  const actorRole = getRole(actorEmail);
  if (!allowedRoles.includes(actorRole)) throw actionError("forbidden", 403);
  if (!targetEmail) throw actionError("email required");
  if (targetEmail === actorEmail) throw actionError(`cannot ${verb} urself`);
  if ((ROLE_VALUES[getRole(targetEmail)] || 0) >= (ROLE_VALUES[actorRole] || 0)) {
    throw actionError(`cannot ${verb} user with equal or higher role`, 403);
  }
  return actorRole;
}

function notifyStaff(event, targetEmail) {
  for (const [, s] of io.sockets.sockets) {
    if (["admin", "owner"].includes(s.userRole)) s.emit(event, targetEmail);
  }
}

export function banUser(actorEmail, targetEmail, reason) {
  moderationTarget(actorEmail, targetEmail, "ban", ["admin", "owner"]);
  const banReason = reason || "no reason given";
  const bannedIp = banIpFor(targetEmail);
  addBan(targetEmail, banReason, bannedIp);
  addIpBan(bannedIp);
  privateChannels.removeEverywhere(targetEmail);
  forEachUserSocket(targetEmail, (s) => {
    s.emit("banned", banReason);
    s.skipLeaveMessage = true;
    s.disconnect();
  });
  notifyStaff("userBanned", targetEmail);
  emitAllUserLists();
  return { reason: banReason };
}

export function unbanUser(actorEmail, targetEmail) {
  if (!["admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
  if (!targetEmail) throw actionError("email required");
  removeIpBan(getBanIp(targetEmail));
  removeBan(targetEmail);
  notifyStaff("userUnbanned", targetEmail);
  emitAllUserLists();
  return {};
}

export function kickUser(actorEmail, targetEmail, reason) {
  moderationTarget(actorEmail, targetEmail, "kick", ["mod", "admin", "owner"]);
  const kickReason = reason || "no reason given";
  let kicked = false;
  forEachUserSocket(targetEmail, (s) => {
    s.emit("kicked", kickReason);
    s.skipLeaveMessage = true;
    s.disconnect();
    kicked = true;
  });
  return { reason: kickReason, kicked };
}

export function muteUser(actorEmail, targetEmail, durationMinutes, reason) {
  moderationTarget(actorEmail, targetEmail, "mute", ["mod", "admin", "owner"]);
  const muteReason = reason || "no reason given";
  let until = null;
  if (durationMinutes !== null && durationMinutes !== undefined) {
    const minutes = parseInt(durationMinutes);
    if (isNaN(minutes) || minutes < 0) throw actionError("invalid duration");
    until = Date.now() + minutes * 60 * 1000;
  }
  setMute(targetEmail, muteReason, until);
  forEachUserSocket(targetEmail, (s) => s.emit("muted", { reason: muteReason, until }));
  notifyStaff("userMuted", targetEmail);
  emitAllUserLists();
  return { muteReason, until };
}

export function unmuteUser(actorEmail, targetEmail) {
  if (!["mod", "admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
  if (!targetEmail) throw actionError("email required");
  deleteMute(targetEmail);
  forEachUserSocket(targetEmail, (s) => s.emit("unmuted"));
  notifyStaff("userUnmuted", targetEmail);
  emitAllUserLists();
  return {};
}

export function setUserHidden(actorEmail, targetEmail, hidden) {
  if (!["admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
  if (typeof targetEmail !== "string" || !targetEmail.trim()) throw actionError("email required");
  const email = normalizeEmail(targetEmail);
  if (hidden) setHidden(email);
  else removeHidden(email);
  emitAllUserLists();
  return {};
}

export function clearUserCustomStatus(actorEmail, targetEmail) {
  moderationTarget(actorEmail, targetEmail, "clear the status of", ["mod", "admin", "owner"]);
  return clearCustomStatusFor(targetEmail);
}

export function banIpFor(email) {
  for (const [, s] of io.sockets.sockets) {
    if (s.userEmail === email && s.userIP) return s.userIP;
  }
  return getLastIpByEmail(email);
}
