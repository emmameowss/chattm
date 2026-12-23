import { randomUUID } from "crypto";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { io, clerk, s3 } from "../context.js";
import { applyBadgeDisplay, getUserSettings, getRole, isVerified, isRedVerified, getProfileData, dmStore, setProfileStatus, setLastSeen, getStoredUsername, getHandle, setColor, deleteColor, setProfileBio, setProfilePronouns, saveUsername, saveHandle, getHandleHolder, isHandleTaken, getHandleRecord, setCustomStatus, clearCustomStatus, saveVerificationNotification } from "../db/index.js";
import { normalizeNameColor, canUseRedColor, isBlockedColor } from "../lib/colors.js";
import { actionError } from "../lib/errors.js";
import { normalizeHandle, clerkHandleAction, deriveHandle, isValidHandle, HANDLE_COOLDOWN_MS, clerkHandleError } from "../lib/handles.js";
import { containsBlockedLink } from "../lib/media.js";
import { profileUpdateRecipients, validateCustomStatus, activeCustomStatus } from "../lib/profile.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { isValidUsername, isValidReactionEmoji } from "../lib/validation.js";
import { userIdentity } from "./auth.js";
import { clerkIdFor } from "./clerk.js";
import { directMessages } from "./instances.js";
import { authorLook, isMuted } from "./messages.js";
import { forEachUserSocket, roomOf, emitOnlineUserCount, emitAllUserLists, isInvisible, emitUserList } from "./presence.js";

export function shownBadges(email, flags) {
  const badges = applyBadgeDisplay(flags, getUserSettings(email).badgeDisplay, getRole(email));
  return { isOwner: badges.owner, verified: badges.verified, redVerified: badges.redVerified };
}

export function badgeSettingsFor(email) {
  const role = getRole(email);
  return {
    display: getUserSettings(email).badgeDisplay,
    unlocked: ["admin", "owner"].includes(role)
      ? { verified: true, red: true, owner: true }
      : { verified: isVerified(email), red: isRedVerified(email), owner: role === "owner" },
  };
}

export function profileStyles(email) {
  const { nameplate, avatarRing } = getProfileData(email);
  return { nameplate, avatarRing };
}

export function emitAuthorProfile(email, previousHandle = null) {
  const identity = userIdentity(email);
  if (!identity.handle) return;
  const payload = {
    handle: identity.handle,
    previousHandle: previousHandle && previousHandle !== identity.handle ? previousHandle : null,
    username: identity.username,
    ...authorLook(email),
  };
  for (const s of io.sockets.sockets.values()) {
    if (!s.userEmail || dmStore.hasBlock(s.userEmail, email)) continue;
    s.emit("authorProfileChanged", payload);
  }
}

export function applyStatus(email, status) {
  const value = status === "offline" ? "invisible" : status;
  if (!["online", "idle", "dnd", "invisible"].includes(value)) throw actionError("choose a valid status");
  setProfileStatus(email, value);
  if (value !== "invisible") setLastSeen(email);
  let username = getStoredUsername(email);
  forEachUserSocket(email, (session) => {
    session.cachedStatus = value;
    username = session.username || username;
    if (value === "invisible") {
      directMessages.stopTyping(session);
      if (session.currentChannel) session.to(roomOf(session.currentChannel)).emit("stopTyping", session.username);
    }
    session.emit("savedProfile", getProfileData(email));
  });
  emitOnlineUserCount();
  emitAllUserLists();
  io.emit("profilePresenceChanged", getHandle(email) ?? username);
  return value;
}

export function applyNameColor(email, input) {
  if (!checkRateLimit(email, "set-color", 20, 60_000)) throw actionError("you're changing colors too fast, slow down", 429);
  const color = normalizeNameColor(input, canUseRedColor(email));
  if (color === undefined) throw actionError("enter a hex color, a color name or a pride flag");
  if (color && isBlockedColor(color)) throw actionError("that color is too hard to read; choose another");
  if (color) setColor(email, color);
  else deleteColor(email);
  forEachUserSocket(email, (s) => {
    s.cachedColor = color;
    s.emit("colorChanged", color);
  });
  emitAllUserLists();
  emitAuthorProfile(email);
  return color;
}

export function updateProfileAs(email, { bio, pronouns }) {
  if (bio !== undefined) setProfileBio(email, String(bio ?? "").slice(0, 300));
  if (pronouns !== undefined) setProfilePronouns(email, String(pronouns ?? "").slice(0, 40));
  refreshDmProfiles();
  forEachUserSocket(email, (s) => s.emit("savedProfile", getProfileData(email)));
  return getProfileData(email);
}

export function renameUser(email, name) {
  if (name === "pending" || !isValidUsername(name)) {
    throw actionError("invalid display name, make sure it's within the character limit and uses only letters and numbers");
  }
  const previous = getStoredUsername(email);
  if (previous === name) return name;
  saveUsername(email, name);
  forEachUserSocket(email, (s) => {
    s.username = name;
    s.emit("userRenamed", { from: previous, to: name });
  });
  if (previous) io.emit("userRenamedSys", { from: previous, to: name });
  refreshDmProfiles();
  emitOnlineUserCount();
  emitAllUserLists();
  emitAuthorProfile(email);
  return name;
}

function applyHandle(email, handle, { confirmed, changedAt, source = "user" }) {
  const previousHandle = getHandle(email);
  saveHandle(email, handle, { confirmed, changedAt, source });
  forEachUserSocket(email, (s) => {
    s.handle = handle;
    s.handleConfirmed = !!confirmed;
    s.emit("savedHandle", { handle, confirmed: !!confirmed });
  });
  refreshDmProfiles();
  emitAllUserLists();
  emitAuthorProfile(email, previousHandle);
}

export function syncClerkHandle(email, clerkUsername, { changedAt } = {}) {
  const handle = normalizeHandle(clerkUsername ?? "");
  const holder = getHandleHolder(handle);
  const action = clerkHandleAction({ clerkHandle: handle, email, holder });
  if (action === "conflict") {
    console.warn(`clerk username @${handle} for ${email} is held locally by another confirmed account`);
    return;
  }
  if (action === "reassign") {
    const next = deriveHandle(getStoredUsername(holder.email) ?? handle, (h) => h === handle || !!getHandleHolder(h));
    applyHandle(holder.email, next, { confirmed: 0, changedAt: null, source: "reassigned" });
  }
  if (action === "take" || action === "reassign") applyHandle(email, handle, { confirmed: 1, changedAt, source: "clerk" });
  else if (action === "same" && !holder.confirmed) applyHandle(email, handle, { confirmed: 1, source: "clerk" });
}

const handleChangesInFlight = new Set();

export async function setHandleAs(email, input, options = {}) {
  if (handleChangesInFlight.has(email)) throw actionError("your username is already being saved", 429);
  if (!checkRateLimit(email, "handle-change", 10, 60 * 60 * 1000)) throw actionError("too many username changes, try again later", 429);
  handleChangesInFlight.add(email);
  try {
    return await saveHandleChange(email, input, options);
  } finally {
    handleChangesInFlight.delete(email);
  }
}

async function saveHandleChange(email, input, { force = false } = {}) {
  const handle = normalizeHandle(input);
  if (!isValidHandle(handle)) throw actionError("usernames are 4-20 characters: a-z, 0-9, _ or -");
  if (isHandleTaken(handle, email)) throw actionError(`the username "${handle}" is already taken`, 409);
  const record = getHandleRecord(email);
  const firstConfirm = !!record && !record.confirmed && record.handle === handle;
  if (record?.confirmed && record.handle === handle) return handle;
  if (!force && !firstConfirm && record?.changedAt && Date.now() - record.changedAt < HANDLE_COOLDOWN_MS) {
    throw actionError(`you can change your username again ${new Date(record.changedAt + HANDLE_COOLDOWN_MS).toLocaleString()}`, 429);
  }
  const clerkId = await clerkIdFor(email);
  if (clerkId) {
    try {
      await clerk.users.updateUser(clerkId, { username: handle });
    } catch (e) {
      const { status, message } = clerkHandleError(e, handle);
      if (status === 503) console.error("clerk username update failed:", e);
      throw actionError(message, status);
    }
  }
  if (isHandleTaken(handle, email)) throw actionError(`the username "${handle}" is already taken`, 409);
  applyHandle(email, handle, { confirmed: 1, changedAt: firstConfirm ? record.changedAt ?? null : Date.now(), source: "user" });
  forEachUserSocket(email, (s) => s.emit("handleSaved", handle));
  return handle;
}

export function announceProfileChange(email) {
  const profile = getProfileData(email);
  forEachUserSocket(email, (s) => s.emit("savedProfile", profile));
  const ownerInvisible = isInvisible(email);
  if (ownerInvisible) return;
  const username = getStoredUsername(email) || [...io.sockets.sockets.values()].find((s) => s.userEmail === email && s.username)?.username;
  const viewers = [...io.sockets.sockets.values()].filter((s) => s.userEmail).map((s) => ({ email: s.userEmail, socket: s }));
  for (const viewer of profileUpdateRecipients(email, viewers, { ownerInvisible, hasBlock: dmStore.hasBlock })) {
    viewer.socket.emit("profileUpdated", getHandle(email) ?? username);
  }
  emitUserList();
}

export function setCustomStatusFor(email, payload) {
  if (!email) throw actionError("sign in to set a custom status", 403);
  if (!checkRateLimit(email, "custom-status", 20, 60_000)) throw actionError("you're changing your status too fast, slow down", 429);
  const input = payload && typeof payload === "object" ? payload : {};
  let status;
  try {
    status = validateCustomStatus(
      { emoji: input.emoji, text: input.text, expiresAt: input.expiresAt },
      { now: Date.now(), isValidEmoji: isValidReactionEmoji },
    );
  } catch (error) {
    throw actionError(error.message);
  }
  if (status && isMuted(email) && getRole(email) !== "owner") throw actionError("you can't set a custom status while muted", 403);
  if (status && containsBlockedLink(status.text)) throw actionError("media links from that site aren't allowed in a status");
  if (status) setCustomStatus(email, status);
  else clearCustomStatus(email);
  announceProfileChange(email);
  return { customStatus: status };
}

export function clearCustomStatusFor(email) {
  clearCustomStatus(email);
  announceProfileChange(email);
  return { customStatus: null };
}

export function customStatusFor(email, { includeHidden = false } = {}) {
  if (!email) return null;
  if (!includeHidden && isInvisible(email)) return null;
  return activeCustomStatus(getProfileData(email), Date.now());
}

export function deleteBannerObject(key) {
  if (!key || !key.startsWith("banners/") || !process.env.AWS_S3_BUCKET) return Promise.resolve();
  return s3.send(new DeleteObjectCommand({ Bucket: process.env.AWS_S3_BUCKET, Key: key }))
    .catch((error) => console.error("failed to delete banner:", key, error));
}

export function notifyVerificationChange(email, previous, kind = "regular", reason = "") {
  const state = { role: getRole(email), verified: isVerified(email), redVerified: isRedVerified(email) };
  const changed = previous.role !== state.role || previous.verified !== state.verified || previous.redVerified !== state.redVerified;
  const red = kind === "red";
  const enabled = red ? state.redVerified : state.verified;
  const badgeChanged = (red ? previous.redVerified : previous.verified) !== enabled;
  let message = `your ${red ? "red verification" : "regular verification"} was removed.`;
  if (enabled) {
    const badge = red ? "red" : "blue";
    const congratulations = badgeChanged
      ? red ? "congratulations, you've received red verification!" : "congratulations, you've been verified!"
      : previous.role === "user" && state.role === "mod"
        ? "congratulations, you're now a moderator!" : "your verification has been updated!";
    const moderationAdded = !["mod", "admin", "owner"].includes(previous.role) &&
      ["mod", "admin", "owner"].includes(state.role);
    message = moderationAdded
      ? `${congratulations} you now have access to moderation permissions and a ${badge} badge next to your name!`
      : `${congratulations} you now have a ${badge} badge next to your name!`;
  } else if (!badgeChanged) {
    message = "your verification has been updated.";
  }
  const notification = changed ? {
    id: randomUUID(),
    createdAt: Date.now(),
    message,
    reason: enabled && reason ? reason : null,
    type: red ? "red-verification" : "success",
    celebrate: enabled && (badgeChanged || (!["mod", "admin", "owner"].includes(previous.role) &&
      ["mod", "admin", "owner"].includes(state.role))),
  } : null;
  if (notification) saveVerificationNotification(email, notification);
  forEachUserSocket(email, socket => {
    socket.userRole = state.role;
    socket.cachedVerified = state.verified;
    socket.cachedRedVerified = state.redVerified;
    socket.emit("uRole", state.role);
    socket.emit("verificationChanged", state);
    if (notification) socket.emit("verificationNotification", notification);
  });
}

export function refreshDmProfiles() {
  const emails = new Set([...io.sockets.sockets.values()].map(socket => socket.userEmail));
  for (const email of emails) directMessages.update(email);
}
