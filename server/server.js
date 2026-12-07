import "dotenv/config";
import { createAdminSecurity } from "./admin-security.js";
import { Server } from "socket.io";
import { createServer } from "http";
import formidable from "formidable";
import { createClerkClient, verifyToken } from "@clerk/backend";
import fetch from "node-fetch";
import { randomBytes } from "crypto";
import { readFile, appendFile, unlink } from "fs/promises";
import { extname, isAbsolute, normalize, resolve, sep } from "path";
import { execSync } from "child_process";
import { randomUUID } from "crypto";
import {
  S3Client,
  PutObjectCommand,
  ListObjectsV2Command,
  CopyObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import {
  db,
  saveVerificationNotification,
  getVerificationNotifications,
  dismissVerificationNotification,
  dmStore,
  pcStore,
  deleteSessionsByClerkId,
  addActionLog,
  getActionLogs,
  createReport,
  hasOpenReport,
  getOpenReportCount,
  getReportStats,
  getReports,
  getReportById,
  addReportNote,
  updateReportStatus,
  deleteReport,
  getHistory,
  addMessage,
  deleteMessage,
  clearMessages,
  getMessageById,
  addPollMessage,
  getPoll,
  setPollVote,
  endPoll,
  listOpenPolls,
  getMessagesAround,
  getKeywords,
  setKeywords,
  getPreferences,
  setPreferences,
  editMessageText,
  setMessagePinned,
  getPinnedMessages,
  getMessageReactions,
  toggleReaction,
  getUserSettings,
  setUserSettings,
  getBackgroundSettings,
  setBackground,
  setBackgroundStrength,
  setSavedBackgrounds,
  exportUserData,
  deleteUserData,
  recordMcpUse,
  getMcpConnection,
  listMcpConnections,
  setMcpConnectionRevoked,
  getChannelMessages,
  searchMessages,
  listChannels,
  setChannelTopic,
  getChannelPosting,
  setChannelPosting,
  getChannelSlowmode,
  setChannelSlowmode,
  renameChannel,
  channelExists,
  createChannel,
  deleteChannel,
  getSession,
  saveSession,
  deleteSession,
  getColor,
  setColor,
  deleteColor,
  getMute,
  setMute,
  deleteMute,
  getExpiredMutes,
  isBanned,
  getBanReason,
  getBanIp,
  addBan,
  removeBan,
  isIpBanned,
  addIpBan,
  removeIpBan,
  getSetting,
  setSetting,
  migrateFromFiles,
  getLastIpByEmail,
  getStoredUsername,
  saveUsername,
  getEmailByHandle,
  getEmailByHandleAt,
  getHandleHistory,
  searchHandles,
  getHandle,
  getHandleRecord,
  getHandleHolder,
  isHandleTaken,
  saveHandle,
  ensureHandle,
  getAvatar,
  setAvatar,
  deleteAvatar,
  getCustomEmoji,
  addCustomEmoji,
  removeCustomEmoji,
  isVerified,
  setVerified,
  removeVerified,
  isRedVerified,
  setRedVerified,
  removeRedVerified,
  applyBadgeDisplay,
  setBadgeDisplay,
  BADGE_DISPLAY_VALUES,
  getProfileData,
  setProfileBio,
  setProfileStatus,
  setProfilePronouns,
  setProfileBanner,
  clearProfileBanner,
  setProfileBannerFocus,
  setProfileTheme,
  setProfileNameplate,
  setProfileAvatarRing,
  setCustomStatus,
  clearCustomStatus,
  clearExpiredCustomStatuses,
  getProfileBadges,
  countGivenProfileBadges,
  countPickedProfileBadges,
  addProfileBadge,
  removeProfileBadge,
  getProfileBadge,
  pickCatalogBadge,
  setProfileBadgeHidden,
  setProfileBadgeOrder,
  listBadgeCatalog,
  getCatalogBadge,
  catalogLabelTaken,
  addCatalogBadge,
  updateCatalogBadge,
  deleteCatalogBadge,
  setLastSeen,
  getRecentUsers,
  getDbStats,
  getActivityStats,
  getAllHistory,
  setRole,
  getRole,
  isHidden,
  getHiddenUsers,
  setHidden,
  removeHidden,
} from "./db.js";
import { createDmService } from "./dm.js";
import { createPrivateChannelService } from "./private-channels.js";
import { createMcpService } from "./mcp.js";
import { HANDLE_COOLDOWN_MS, normalizeHandle, isValidHandle, deriveHandle, clerkHandleAction, isEmailTarget, clerkHandleError } from "./handles.js";
import { imageTypeOf, parseThemePresetIds, validateTheme, validateProfileStyle, validateFocus, canViewProfile, profileUpdateRecipients, validateCustomStatus, activeCustomStatus, validateProfileBadge, validateBadgeOrder, validateBackground, validateCustomBackground, validateBackgroundStrength } from "./profile.js";
import { verifyWebhook } from "@clerk/backend/webhooks"

const themePresetIds = parseThemePresetIds(await readFile(resolve(process.cwd(), "../app/name-colors.js"), "utf8"));
const backgroundPresetIds = new Set([...themePresetIds, ...parseThemePresetIds(await readFile(resolve(process.cwd(), "../app/backgrounds.js"), "utf8"))]);

const httpServer = createServer();
const io = new Server(httpServer, {
  cors: {
    credentials: true,
    origin: [
      "http://localhost:3000",
      "https://chattm.app",
      "https://beta.chattm.app",
    ],
  },
  maxHttpBufferSize: 1e6,
  pingInterval: 10000,
  pingTimeout: 60000,
});
const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

// Clerk handles all real-account auth. The frontend signs users in with
// clerk-js, then POSTs the resulting session JWT to /clerk-login where we
// verify it here and mint one of our own SQLite sessions.
const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
const adminSecurity = createAdminSecurity({ clerk, requireTwoFactor: process.env.ADMIN_2FA_REQUIRED !== "false" });

// Origins allowed to present Clerk session tokens to /clerk-login. Set
// CLERK_AUTHORIZED_PARTIES to a comma-separated list of your frontend origins
// (e.g. "https://chat.emmameowss.gay,https://chattm.app") so a token minted for
// another origin can't be replayed against us. Left empty → check is skipped.
const clerkAuthorizedParties = (process.env.CLERK_AUTHORIZED_PARTIES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// migrate from legacy files on first run
await migrateFromFiles();

// Serialize library changes and storage sync so a reload cannot race an upload.
let emojiMutation = Promise.resolve();

async function withEmojiMutation(action) {
  const previous = emojiMutation;
  let release;
  emojiMutation = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    return await action();
  } finally {
    release();
  }
}

function syncEmojisFromS3() {
  return withEmojiMutation(syncEmojisFromS3Unlocked);
}

function emojiStorageKey(publicUrl) {
  const prefix = (process.env.AWS_S3_PUBLIC_URL || '').replace(/\/+$/, '') + '/';
  if (!publicUrl.startsWith(prefix)) throw new Error('invalid emoji storage URL');
  const key = publicUrl.slice(prefix.length).split('?')[0];
  if (!key.startsWith('emojis/')) throw new Error('invalid emoji storage key');
  return key;
}

// sync emojis from S3 emojis/ folder into DB on startup
async function syncEmojisFromS3Unlocked() {
  if (!process.env.AWS_S3_BUCKET || !process.env.AWS_S3_PUBLIC_URL) return null;
  const existing = getCustomEmoji();
  const found = new Set();
  let continuationToken;
  let added = 0;
  do {
    const res = await s3.send(
      new ListObjectsV2Command({
        Bucket: process.env.AWS_S3_BUCKET,
        Prefix: "emojis/",
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of res.Contents ?? []) {
      const filename = obj.Key.split("/").pop();
      if (!filename) continue;
      const ext = extname(filename);
      const name = filename.slice(0, ext ? -ext.length : undefined);
      if (!name) continue;
      const shortcode = `:${name}:`;
      found.add(shortcode);
      if (!existing[shortcode]) {
        addCustomEmoji(
          shortcode,
          `${process.env.AWS_S3_PUBLIC_URL}/${obj.Key}`,
        );
        added++;
      }
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : null;
  } while (continuationToken);

  // remove DB entries no longer present on S3
  let removed = 0;
  for (const shortcode of Object.keys(existing)) {
    if (!found.has(shortcode)) {
      removeCustomEmoji(shortcode);
      removed++;
    }
  }

  if (added || removed) {
    console.log(`emoji sync: +${added} added, -${removed} removed`);
    io.emit("emojiUpdate", getCustomEmoji());
  }
  return { added, removed };
}
await syncEmojisFromS3().catch(e => console.log("emoji S3 sync failed:", e.message));

const msgcooldown = 1000;
const lastmessage = {};
const MAX_MESSAGE_LENGTH = 2000

const allowedMediaDomains = [
  'cdn.chattm.app',
  'chattm.app',
  'imgur.com', 'i.imgur.com',
  'youtube.com', 'youtu.be',
  'vimeo.com',
  'giphy.com', 'media.giphy.com',
  'tenor.com', 'media.tenor.com',
  'streamable.com',
  'gfycat.com',
  'twitch.tv',
  'spotify.com'
];
try {
  if (process.env.AWS_S3_PUBLIC_URL) {
    const host = new URL(process.env.AWS_S3_PUBLIC_URL).hostname.toLowerCase();
    if (host && !allowedMediaDomains.includes(host)) allowedMediaDomains.push(host);
  }
} catch (e) {
  console.log("couldn't parse AWS_S3_PUBLIC_URL for the media allowlist");
}

const mediaExtensions = /\.(jpg|jpeg|png|gif|webp|bmp|svg|mp4|mov|avi|webm|mkv|flv|wmv|m4v)(\?.*)?$/i;

function isAllowedMediaHost(hostname) {
  return allowedMediaDomains.some(
    (domain) => hostname === domain || hostname.endsWith('.' + domain),
  );
}

function containsBlockedLink(text) {
  if (!text) return false
  const urls = [...text.matchAll(/(?=(https?:\/\/(?:(?!\|\||\*\*|~~|`)\S)+))/gi)]
    .flatMap(([, url]) => [url, url.replace(/[*_]+$/, "")])

  for (const url of urls) {
    try {
      const urlObj = new URL(url)
      if (!mediaExtensions.test(url)) continue
      if (!isAllowedMediaHost(urlObj.hostname.toLowerCase())) return true
    } catch (e) {
      continue;
    }
  }
  return false
}

function isBlockedImageUrl(image) {
  if (image === undefined || image === null || image === "") return false;
  if (typeof image !== "string") return true;
  try {
    const urlObj = new URL(image);
    if (!["http:", "https:"].includes(urlObj.protocol)) return true;
    return !isAllowedMediaHost(urlObj.hostname.toLowerCase());
  } catch (e) {
    return true;
  }
}

const rateLimits = new Map();
function checkRateLimit(ip, key, max, windowMs) {
  const now = Date.now();
  const k = `${ip}:${key}`;
  const timestamps = (rateLimits.get(k) ?? []).filter(
    (t) => now - t < windowMs,
  );
  if (timestamps.length >= max) return false;
  timestamps.push(now);
  rateLimits.set(k, timestamps);
  return true;
}
setInterval(
  () => {
    const now = Date.now();
    for (const [k, timestamps] of rateLimits) {
      const fresh = timestamps.filter((t) => now - t < 60 * 60 * 1000);
      if (fresh.length === 0) rateLimits.delete(k);
      else rateLimits.set(k, fresh);
    }
    for (const [email, t] of Object.entries(lastmessage)) {
      if (now - t > 60 * 60 * 1000) delete lastmessage[email];
    }
    for (const [sid, entry] of clerkSessionCache) {
      if (now - entry.checkedAt > CLERK_SESSION_TTL) clerkSessionCache.delete(sid);
    }
  },
  10 * 60 * 1000,
);

const STAFF_ACTIONS = {
  ban: { action: "user.ban", category: "moderation" },
  unban: { action: "user.unban", category: "moderation" },
  kick: { action: "user.kick", category: "moderation" },
  mute: { action: "user.mute", category: "moderation" },
  unmute: { action: "user.unmute", category: "moderation" },
  hide: { action: "user.hide", category: "moderation" },
  unhide: { action: "user.unhide", category: "moderation" },
  createchannel: { action: "channel.create", category: "content" },
  deletechannel: { action: "channel.delete", category: "content" },
  deletemessage: { action: "message.delete", category: "content" },
  pinmessage: { action: "message.pin", category: "content" },
  channeltopic: { action: "channel.topic", category: "content" },
  renamechannel: { action: "channel.rename", category: "content" },
  channelposting: { action: "channel.posting", category: "content" },
  channelslowmode: { action: "channel.slowmode", category: "content" },
  unpinmessage: { action: "message.unpin", category: "content" },
  endpoll: { action: "poll.end", category: "content" },
};

function recordStaffAction(socket, command, { target = null, outcome = "success", details = {} } = {}) {
  const definition = STAFF_ACTIONS[command];
  if (!definition || !socket?.userEmail) return;
  try {
    addActionLog({
      actorEmail: socket.userEmail,
      actorUsername: socket.username || getStoredUsername(socket.userEmail),
      actorRole: socket.userRole || getRole(socket.userEmail),
      action: definition.action,
      category: definition.category,
      target,
      outcome,
      details: { source: "chat command", ...details },
    });
  } catch (error) {
    console.error("failed to record staff command:", error);
  }
}

function staffCommandTarget(command, rest) {
  return String(rest || "").trim().split(/\s+/, 1)[0] || null;
}

const commands = {
  "/ban": {
    minRole: "admin",
    run: async (socket, rest, data) => {
      const args = rest.split(" ");
      let target = args[0] || "";
      const banReason = args.slice(1).join(" ") || "no reason given";
      if (!target) {
        recordStaffAction(socket, "ban", { outcome: "failed", details: { reason: banReason } });
        socket.emit("commandError", "usage: /ban <username or email> [reason]", 'error');
        return;
      }
      if (!isEmailTarget(target)) {
        target = getEmailByHandle(target);
        if (!target) {
          recordStaffAction(socket, "ban", { target: args[0] || null, outcome: "failed", details: { reason: banReason, failure: "target user not found" } });
          socket.emit("commandError", `no user found with username ${args[0]}`, 'error');
          return;
        }
      }
      const targetEmail = target;
      const bannedIp = banIpFor(targetEmail);
      addBan(targetEmail, banReason, bannedIp);
      addIpBan(bannedIp);
      recordStaffAction(socket, "ban", { target: targetEmail, details: { reason: banReason } });
      await appendFile(
        "bans.log",
        `${new Date().toISOString()}: ${socket.userEmail} (${socket.username}) banned ${targetEmail} - reason: ${banReason}\n`,
      );
      for (const [, s] of io.sockets.sockets) {
        if (s.userEmail === targetEmail) {
          s.emit("banned", banReason);
          s.skipLeaveMessage = true;
          s.disconnect();
        }
      }
      socket.emit("commandError", `banned ${targetEmail}`, 'success');
    },
  },
  "/unban": {
    minRole: "admin",
    run: (socket, rest) => {
      removeIpBan(getBanIp(rest));
      removeBan(rest);
      recordStaffAction(socket, "unban", { target: rest || null });
      socket.emit("commandError", `unbanned ${rest}`, 'success');
    },
  },
  "/kick": {
    minRole: "mod",
    run: async (socket, rest, data) => {
      const [targetUsername, ...reasonParts] = rest.split(" ");
      const kickReason = reasonParts.join(" ") || "kicked by server";
      if (!targetUsername) {
        recordStaffAction(socket, "kick", { outcome: "failed" });
        socket.emit("commandError", "usage: /kick <username> [reason]", 'error');
        return;
      }
      const target = findSocketByHandle(targetUsername);
      if (!target) {
        recordStaffAction(socket, "kick", { target: targetUsername, outcome: "failed", details: { reason: kickReason, failure: "target user is not online" } });
        socket.emit(
          "commandError",
          `no user found with username ${targetUsername}`,
          'error',
        );
        return;
      }
      target.emit("kicked", kickReason);
      target.skipLeaveMessage = true;
      target.disconnect();
      recordStaffAction(socket, "kick", { target: target.userEmail, details: { reason: kickReason } });
      socket.emit("commandError", `kicked ${targetUsername}`, 'success');
      await appendFile(
        "kicks.log",
        `${new Date().toISOString()}: ${socket.userEmail} (${data.username}) kicked ${targetUsername} - reason: ${kickReason}\n`,
      );
    },
  },
  "/mute": {
    minRole: "mod",
    run: async (socket, rest) => {
      const args = rest.split(" ");
      const targetUsername = args[0];
      const durationStr = args[1];
      const muteReason = args.slice(2).join(" ") || "no reason given";
      const targetEmail =
        findSocketByHandle(targetUsername)?.userEmail ?? null;
      if (!targetEmail) {
        recordStaffAction(socket, "mute", { target: targetUsername || null, outcome: "failed", details: { reason: muteReason, failure: "target user is not online" } });
        socket.emit(
          "commandError",
          `no user found with username ${targetUsername}`,
          'error',
        );
        return;
      }
      const durationMs = durationStr ? parseDuration(durationStr) : null;
      if (durationStr && !durationMs) {
        recordStaffAction(socket, "mute", { target: targetEmail, outcome: "failed", details: { reason: muteReason, duration: durationStr, failure: "invalid duration format" } });
        socket.emit("commandError", "invalid duration format", 'error');
        return;
      }
      setMute(
        targetEmail,
        muteReason,
        durationMs ? Date.now() + durationMs : null,
      );
      recordStaffAction(socket, "mute", { target: targetEmail, details: { reason: muteReason, duration: durationStr || "indefinite" } });
      const m = getMute(targetEmail);
      await appendFile(
        "mutes.log",
        `${new Date().toISOString()}: ${socket.userEmail}`,
      );
      forEachUserSocket(targetEmail, (s) =>
        s.emit("muted", { reason: muteReason, until: m.until }),
      );
      socket.emit(
        "commandError",
        `muted ${targetUsername}${durationStr ? " for " + durationStr : ""}`,
        'success',
      );
    },
  },
  "/unmute": {
    minRole: "mod",
    run: (socket, rest) => {
      const targetUsername = rest;
      const targetEmail =
        findSocketByHandle(targetUsername)?.userEmail ?? null;
      if (!targetEmail || !getMute(targetEmail)) {
        recordStaffAction(socket, "unmute", { target: targetUsername || null, outcome: "failed", details: { failure: "target user is not muted or online" } });
        socket.emit("commandError", `${targetUsername} is not muted`, 'info');
        return;
      }
      deleteMute(targetEmail);
      recordStaffAction(socket, "unmute", { target: targetEmail });
      forEachUserSocket(targetEmail, (s) => s.emit("unmuted"));
      socket.emit("commandError", `unmuted ${targetUsername}`, 'success');
    },
  },
  "/whois": {
    minRole: "owner",
    run: (socket, rest) => {
      const foundEmail = getEmailByHandle(rest);
      if (foundEmail) {
        socket.emit("commandError", `${getStoredUsername(foundEmail) ?? "no display name"} (@${getHandle(foundEmail)}): ${foundEmail}`, 'success');
      } else {
        socket.emit("commandError", `no user found with username "${rest}"`, 'error');
      }
    },
  },
  "/nick": {
    minRole: "user",
    run: (socket, rest) => {
      const nick = rest;
      if (!isValidUsername(nick)) {
        socket.emit("commandError", "invalid display name", 'error');
        return;
      }
      const prevUser = socket.username;
      socket.username = nick;
      saveUsername(socket.userEmail, nick);
      refreshDmProfiles();
      emitAuthorProfile(socket.userEmail);
      if (prevUser && prevUser !== nick) {
        socket.emit("userRenamed", { from: prevUser, to: nick });
      }
      emitAllUserLists();
    },
  },
  "/username": {
    minRole: "user",
    run: async (socket, rest) => {
      try {
        const handle = await setHandleAs(socket.userEmail, rest);
        socket.emit("commandError", `your username is now @${handle}`, 'success');
      } catch (e) {
        socket.emit("commandError", e.expose ? e.message : "could not change your username", 'error');
        if (e.statusCode === 409) socket.emit("handleTaken", normalizeHandle(rest));
      }
    },
  },
  "/color": {
    minRole: "user",
    run: (socket, rest) => {
      const colorinput = rest.toLowerCase();
      const prideFlags = {
        pride: "flag:pride",
        rainbow: "flag:pride",
        gay: "flag:gay",
        trans: "flag:trans",
        transgender: "flag:trans",
        bi: "flag:bi",
        bisexual: "flag:bi",
        lesbian: "flag:lesbian",
        nb: "flag:nb",
        nonbinary: "flag:nb",
        enby: "flag:nb",
      };
      if (["red-verified", "redverified"].includes(colorinput)) {
        if (!canUseRedColor(socket.userEmail)) {
          socket.emit("commandError", "only red verified users, admins and owners can use the red verified color", 'error');
          return;
        }
        setColor(socket.userEmail, RED_VERIFIED_COLOR);
        socket.cachedColor = RED_VERIFIED_COLOR;
        socket.emit("colorChanged", RED_VERIFIED_COLOR);
        emitAllUserLists();
        emitAuthorProfile(socket.userEmail);
        return;
      }
      const color = prideFlags[colorinput] ??
        [`flag:${colorinput}`, `gradient:${colorinput}`].find(key => NAME_FLAG_COLORS.has(key)) ??
        colorinput;
      if (isBlockedColor(color)) {
        socket.emit("commandError", "please choose a different color", 'error');
        return;
      }
      setColor(socket.userEmail, color);
      socket.cachedColor = color;
      socket.emit("colorChanged", color);
      emitAllUserLists();
      emitAuthorProfile(socket.userEmail);
    },
  },
  "/hide": {
    minRole: 'admin',
    run: (socket, rest) => {
      const targetEmail = getEmailByHandle(rest)
      if (!targetEmail) {
        recordStaffAction(socket, "hide", { target: rest || null, outcome: "failed", details: { failure: "target user not found" } });
        socket.emit('commandError', `no user found with username ${rest}`, 'error')
        return
      }
      setHidden(targetEmail)
      recordStaffAction(socket, "hide", { target: targetEmail });
      emitAllUserLists()
      socket.emit('commandError', `hid ${rest} from user list`, 'success')
    },
  },
  "/unhide": {
    minRole: 'admin',
    run: (socket, rest) => {
      const targetEmail = getEmailByHandle(rest)
      if (!targetEmail) {
        recordStaffAction(socket, "unhide", { target: rest || null, outcome: "failed", details: { failure: "target user not found" } });
        socket.emit('commandError', `no user found with username ${rest}`, 'error')
        return
      }
      removeHidden(targetEmail)
      recordStaffAction(socket, "unhide", { target: targetEmail });
      emitAllUserLists()
      socket.emit('commandError', `unhid ${rest} on user list`, 'success')
    },
  },
};

commands["/colour"] = commands["/color"];

let chatMuted = getSetting("chat_muted") === "1";
let statsDisabled = getSetting("stats_disabled") === "1";
let status = "";
let maintenance = getSetting("maintenance") === "1";
let reason = getSetting("maintenance_reason") ?? "";
let maintenanceUntil = Number(getSetting("maintenance_until")) || null;
let maintenanceTimer = null;
const MAINTENANCE_ROLES = ["mod", "admin", "owner"];
const MAX_MAINTENANCE_MINUTES = 7 * 24 * 60;

function canBypassMaintenance(role) {
  return MAINTENANCE_ROLES.includes(role);
}

function maintenanceState() {
  return { maintenance, reason, until: maintenance ? maintenanceUntil : null };
}

function scheduleMaintenanceEnd() {
  clearTimeout(maintenanceTimer);
  maintenanceTimer = null;
  if (!maintenance || !maintenanceUntil) return;
  const delay = maintenanceUntil - Date.now();
  if (delay <= 0) {
    endMaintenanceOnSchedule();
    return;
  }
  maintenanceTimer = setTimeout(scheduleMaintenanceEnd, Math.min(delay, 2 ** 31 - 1));
}

function endMaintenanceOnSchedule() {
  const previousReason = reason;
  disableMaintenance();
  try {
    addActionLog({
      actorEmail: "system",
      actorUsername: "system",
      actorRole: "system",
      action: "maintenance.disable",
      category: "settings",
      target: "maintenance",
      details: { source: "schedule", previousReason: previousReason || null },
    });
  } catch (error) {
    console.error("failed to record scheduled maintenance end:", error);
  }
}

function enableMaintenance(newReason, until) {
  maintenance = true;
  reason = newReason;
  maintenanceUntil = until;
  setSetting("maintenance", "1");
  setSetting("maintenance_reason", reason);
  setSetting("maintenance_until", until ? String(until) : "");
  scheduleMaintenanceEnd();
  io.emit("status", `maintenance mode: ${reason}`);
  for (const socket of io.sockets.sockets.values()) {
    if (canBypassMaintenance(getRole(socket.userEmail))) continue;
    socket.emit("maintenance", true);
    setTimeout(() => socket.disconnect(true), 2000);
  }
}

function updateMaintenanceReason(newReason) {
  reason = newReason;
  setSetting("maintenance_reason", reason);
  io.emit("status", `maintenance mode: ${reason}`);
}

function disableMaintenance() {
  maintenance = false;
  reason = "";
  maintenanceUntil = null;
  setSetting("maintenance", "0");
  setSetting("maintenance_reason", "");
  setSetting("maintenance_until", "");
  scheduleMaintenanceEnd();
  io.emit("status", "");
}

const PORT = process.env.PORT || 3000;
let versionCache = null;
let versionCacheTime = 0;
let statsCache = null;
let statsCacheTime = 0;
let statsFetchPromise = null;
let messagesCache = null;

const types = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

// Trust the address supplied by Cloudflare at the edge; ignore client X-Forwarded-For values.
function getClientIp(source) {
  const headers = source.headers || {};
  const cloudflareIp = headers["cf-connecting-ip"];
  if (typeof cloudflareIp === "string" && cloudflareIp.trim()) return cloudflareIp.trim();
  return source.socket?.remoteAddress || source.address || "unknown";
}

function isSameOriginRequest(req) {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !req.headers.host) return false;
  const protocol = (req.headers["x-forwarded-proto"] || (req.socket?.encrypted ? "https" : "http"))
    .split(",")[0].trim();
  return origin === `${protocol}://${req.headers.host}`;
}

function sessionCookie(id, req) {
  const secure =
    (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return `session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${
    secure ? "; Secure" : ""
  }`;
}

function clearSessionCookie() {
  return "session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// read a standalone page from ../app and substitute <!--TOKEN--> placeholders
async function renderPage(file, replacements = {}) {
  let html = await readFile(resolve(process.cwd(), "../app", file), "utf8");
  for (const [token, value] of Object.entries(replacements)) {
    html = html.split(`<!--${token}-->`).join(value);
  }
  return html;
}

function requireAdminPage(req, res) {
  const user = getRequestUser(req)
  const role = user ? getRole(user.email) : "user"
  if (!user || !["admin", "owner"].includes(role)) {
    res.writeHead(302, { Location: '/' })
    res.end()
    return null;
  }
  return { user, role }
}

function requireStaffPage(req, res) {
  const user = getRequestUser(req);
  const role = user ? getRole(user.email) : "user";
  if (!user || !["mod", "admin", "owner"].includes(role)) {
    res.writeHead(302, { Location: "/" });
    res.end();
    return null;
  }
  return { user, role };
}

function renderAdminNav(role, activePath = "") {
  const items = [
    ["/admin", "layout-dashboard", "overview"],
    ["/admin/users", "users", "users"],
    ["/admin/emoji", "mood-smile", "emoji"],
    ["/admin/customization", "sparkles", "customization"],
    ["/admin/logs", "list-details", "logs"],
    ["/admin/reports", "flag", "reports"],
  ];
  const visibleItems = role === "mod" ? items.filter(([href]) => href === "/admin/reports") : items;
  return visibleItems.map(([href, icon, label]) => {
    const active = href === activePath;
    return `<a href="${href}"${active ? ' class="active" aria-current="page"' : ""}><i class="ti ti-${icon}" aria-hidden="true"></i>${label}</a>`;
  }).join("");
}

async function readJsonRequest(req, maxBytes = 16 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      if (Buffer.byteLength(body) + chunk.length > maxBytes) {
        tooLarge = true;
        body = "";
        return;
      }
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      if (tooLarge) {
        const error = new Error("request body too large");
        error.statusCode = 413;
        rejectBody(error);
        return;
      }
      try {
        resolveBody(body ? JSON.parse(body) : {});
      } catch {
        const error = new Error("invalid JSON body");
        error.statusCode = 400;
        rejectBody(error);
      }
    });
    req.on("error", rejectBody);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function recordReportAction(user, role, action, target, outcome = "success", details = {}) {
  if (!user?.email) return;
  const actorEmail = normalizeEmail(user.email);
  try {
    addActionLog({
      actorEmail,
      actorUsername: getStoredUsername(actorEmail) || actorEmail.split("@")[0],
      actorRole: role || "user",
      action,
      category: "moderation",
      target: target || null,
      outcome,
      details,
    });
  } catch (error) {
    console.error("failed to record report action:", error);
  }
}

// Resolve a current Clerk-backed cookie session.
function getRequestUser(req) {
  const sessionId = parseCookies(req).session;
  if (!sessionId) return null;
  const user = getSession(sessionId);
  if (!user) return null;
  if (!user.clerkId || !user.clerkSessionId) return null;
  return user;
}

function isDevRequest(req) {
  const hostname = (req.headers.host || "").split(":")[0]
  return ["localhost", "127.0.0.1", "beta.chattm.app"].includes(hostname)
}

function getClerkKey(req) {
  return (
    (isDevRequest(req) ? process.env.CLERK_PUBLISHABLE_KEY_DEV : null) ||
    process.env.CLERK_PUBLISHABLE_KEY
  )
}

const NAME_FLAG_COLORS = new Set([
  ...["pride", "trans", "bi", "nb", "lesbian", "gay", "progress", "pan", "ace", "aro", "aroace", "agender",
    "genderfluid", "genderqueer", "bigender", "demigirl", "demiboy", "demisexual", "intersex", "polysexual",
    "omnisexual", "abrosexual", "sapphic", "transfem", "transmasc"].map(name => `flag:${name}`),
  ...["sunset", "ocean", "aurora", "candy", "fire", "forest", "lavender", "mint", "berry", "gold", "ice",
    "neon", "rainbow"].map(name => `gradient:${name}`),
]);

const RED_VERIFIED_COLOR = "red-verified";

function canUseRedColor(email) {
  return isRedVerified(email) || ["admin", "owner"].includes(getRole(email));
}

function dropRedColorIfIneligible(email) {
  if (getColor(email) === RED_VERIFIED_COLOR && !canUseRedColor(email)) setUserColorEverywhere(email, null);
}

function normalizeNameColor(input, allowRedVerified = false) {
  if (input === null) return null;
  if (typeof input !== "string") return undefined;
  const color = input.trim().toLowerCase();
  if (color === RED_VERIFIED_COLOR) return allowRedVerified ? color : undefined;
  if (NAME_FLAG_COLORS.has(color) || /^(#[0-9a-f]{3}|#[0-9a-f]{6}|[a-z]{3,20})$/.test(color)) return color;
  return undefined;
}

function isBlockedColor(color) {
  const lower = color.toLowerCase();
  // block near-white (unreadable on light surfaces)
  if (lower === "#e8e8e8") return true;
  // block any hex color too dark to read on #0e0e0e background
  const hex = lower.replace("#", "");
  let r, g, b;
  if (/^[0-9a-f]{3}$/.test(hex)) {
    r = parseInt(hex[0], 16) * 17;
    g = parseInt(hex[1], 16) * 17;
    b = parseInt(hex[2], 16) * 17;
  } else if (/^[0-9a-f]{6}$/.test(hex)) {
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  } else {
    return false;
  }
  return r < 55 && g < 55 && b < 55;
}

console.log(`loaded ${getHistory().length} messages in history`);

async function getVersionStatus(forceRefresh = false) {
  if (
    !forceRefresh &&
    versionCache &&
    Date.now() - versionCacheTime < 10 * 60 * 1000
  ) {
    return versionCache;
  }
  let result;
  try {
    const localCommit = execSync("git rev-parse HEAD", { cwd: ".." })
      .toString()
      .trim();
    const localCommitDate = execSync("git show -s --format=%cI HEAD", {
      cwd: "..",
    })
      .toString()
      .trim();
    const res = await fetch(
      "https://api.github.com/repos/emmameowss/chattm/commits?per_page=50",
    );
    const commits = await res.json();
    const localIndex = commits.findIndex((c) => c.sha === localCommit);
    const currentCommit = localCommit.slice(0, 7);

    if (localIndex === -1) {
      const latestRemoteDate = commits[0]?.commit?.committer?.date;
      if (
        latestRemoteDate &&
        new Date(localCommitDate) > new Date(latestRemoteDate)
      ) {
        let ahead = 0;
        try {
          ahead = parseInt(
            execSync(`git rev-list --count origin/main..HEAD`, { cwd: ".." })
              .toString()
              .trim(),
          );
        } catch (e) {
          ahead = "1+";
        }
        result = {
          upToDate: false,
          ahead,
          latestCommit: commits[0]?.sha?.slice(0, 7),
          currentCommit,
        };
      } else {
        result = {
          upToDate: false,
          behind: "50+",
          latestCommit: commits[0]?.sha?.slice(0, 7),
          currentCommit,
        };
      }
    } else {
      result = {
        upToDate: localIndex === 0,
        behind: localIndex,
        latestCommit: commits[0]?.sha?.slice(0, 7),
        currentCommit,
      };
    }
  } catch (e) {
    result = { upToDate: null, behind: null, error: e.message };
  }
  versionCache = result;
  versionCacheTime = Date.now();
  return result;
}

function isMuted(email) {
  const m = getMute(email);
  if (!m) return false;
  if (m.until && Date.now() > m.until) {
    deleteMute(email);
    return false;
  }
  return true;
}

function parseDuration(str) {
  const match = str.match(/^(\d+)(s|m|h|d)$/);
  if (!match) return null;
  const num = parseInt(match[1]);
  const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]];
  return num * unit;
}

function isValidUsername(name) {
  return /^[a-zA-Z0-9- ]{1,20}$/.test(name) && name.trim() === name && !name.includes("  ") && name !== "pending";
}
// Clerk accounts use the raw (normalized) email as their in-app identity, so
// every command / lookup treats them identically
function normalizeEmail(email) {
  return String(email ?? "")
    .trim()
    .toLowerCase();
}

setInterval(() => {
  const expired = getExpiredMutes(Date.now());
  for (const email of expired) {
    deleteMute(email);
    for (const [id, s] of io.sockets.sockets) {
      if (s.userEmail === email) {
        s.emit("unmuted");
      }
    }
  }
  if (expired.length) {
    for (const s of io.sockets.sockets.values()) {
      if (["admin", "owner"].includes(s.userRole)) s.emit("adminUsersChanged");
    }
  }
}, 10 * 1000);

const roomOf = (ch) => "channel:" + ch;

setInterval(() => {
  for (const email of clearExpiredCustomStatuses(Date.now())) announceProfileChange(email);
}, 60_000);

function isInvisible(email) {
  return ["invisible", "offline"].includes(getProfileData(email).status);
}

function onlineUserCount() {
  const onlineEmails = new Set();
  for (const socket of io.sockets.sockets.values()) {
    if (socket.username && socket.userEmail && !isInvisible(socket.userEmail)) onlineEmails.add(socket.userEmail);
  }
  return onlineEmails.size;
}

function emitOnlineUserCount() {
  io.emit("usercount", onlineUserCount());
}

function emitAllUserLists() {
  emitUserList();
  refreshDmProfiles();
}

function shownBadges(email, flags) {
  const badges = applyBadgeDisplay(flags, getUserSettings(email).badgeDisplay, getRole(email));
  return { isOwner: badges.owner, verified: badges.verified, redVerified: badges.redVerified };
}

function badgeSettingsFor(email) {
  const role = getRole(email);
  return {
    display: getUserSettings(email).badgeDisplay,
    unlocked: ["admin", "owner"].includes(role)
      ? { verified: true, red: true, owner: true }
      : { verified: isVerified(email), red: isRedVerified(email), owner: role === "owner" },
  };
}

function profileStyles(email) {
  const { nameplate, avatarRing } = getProfileData(email);
  return { nameplate, avatarRing };
}

function buildUserList(channel = "main", includeHidden = false) {
  const publicBadges = (email, flags) => includeHidden
    ? { isOwner: !!flags.owner, verified: !!flags.verified, redVerified: !!flags.redVerified }
    : shownBadges(email, flags);
  const onlineEmails = new Set();
  const onlineUsers = new Map();

  for (const [id, s] of io.sockets.sockets) {
    if (!s.username) continue;
    if (channel !== null && s.currentChannel !== channel) continue;
    if (!onlineUsers.has(s.userEmail)) {
      onlineEmails.add(s.userEmail);
      onlineUsers.set(s.userEmail, {
        username: s.username,
        handle: s.handle ?? getHandle(s.userEmail),
        email: s.userEmail,
        color: s.cachedColor ?? null,
        avatar: s.cachedAvatar ?? null,
        role: s.userRole ?? "user",
        ...publicBadges(s.userEmail, { owner: s.userRole === "owner", verified: s.cachedVerified, redVerified: s.cachedRedVerified }),
        status: !includeHidden && isInvisible(s.userEmail) ? "offline" : s.cachedStatus ?? "online",
        online: includeHidden || !isInvisible(s.userEmail),
        customStatus: customStatusFor(s.userEmail, { includeHidden }),
        ...profileStyles(s.userEmail),
      });
    }
  }

  const users = Array.from(onlineUsers.values())

  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  for (const row of getRecentUsers(cutoff)) {
    if (onlineEmails.has(row.email)) continue;
    users.push({
      username: row.username,
      handle: getHandle(row.email),
      email: row.email,
      color: row.color ?? null,
      avatar: row.avatar ?? null,
      role: row.role ?? "user",
      ...publicBadges(row.email, { owner: row.role === "owner", verified: row.verified, redVerified: row.red_verified }),
      status: !includeHidden && ["invisible", "offline"].includes(row.status) ? "offline" : row.status ?? "online",
      online: false,
      customStatus: customStatusFor(row.email, { includeHidden }),
      nameplate: row.nameplate ?? null,
      avatarRing: row.avatar_ring ?? null,
    });
  }

  return includeHidden ? users : users.filter((u) => !isHidden(u.email));
}

let adminClerkUsersCache = { expiresAt: 0, users: null, promise: null };

async function getAllClerkUsers() {
  if (adminClerkUsersCache.users && adminClerkUsersCache.expiresAt > Date.now()) {
    return adminClerkUsersCache.users;
  }
  if (adminClerkUsersCache.promise) return adminClerkUsersCache.promise;

  adminClerkUsersCache.promise = (async () => {
    const users = [];
    let offset = 0;
    const limit = 500;

    while (true) {
      const page = await clerk.users.getUserList({ limit, offset });
      users.push(...(page.data ?? []));
      offset += page.data?.length ?? 0;
      if (!page.data?.length || offset >= page.totalCount) break;
    }

    adminClerkUsersCache = {
      users,
      expiresAt: Date.now() + 60_000,
      promise: null,
    };
    return users;
  })().catch((e) => {
    adminClerkUsersCache.promise = null;
    throw e;
  });

  return adminClerkUsersCache.promise;
}

async function getActiveClerkSessions(userId) {
  const sessions = [];
  let offset = 0;
  while (true) {
    const page = await clerk.sessions.getSessionList({ userId, status: 'active', limit: 500, offset });
    sessions.push(...page.data);
    offset += page.data.length;
    if (!page.data.length || offset >= page.totalCount) break;
  }
  return sessions;
}

async function buildAdminUserList() {
  const usersByEmail = new Map(
    buildUserList(null, true).map((user) => [user.email, user]),
  );

  for (const clerkUser of await getAllClerkUsers()) {
    const primaryEmail = clerkUser.emailAddresses.find(
      (address) => address.id === clerkUser.primaryEmailAddressId,
    )?.emailAddress;
    if (!primaryEmail) continue;

    const email = normalizeEmail(primaryEmail);
    const role = getRole(email);
    const current = usersByEmail.get(email);
    const clerkAvatar = clerkUser.hasImage ? clerkUser.imageUrl : null;
    if (clerkAvatar && getAvatar(email) !== clerkAvatar) {
      setAvatar(email, clerkAvatar);
      emitAuthorProfile(email);
    }
    usersByEmail.set(email, {
      username:
        current?.username ??
        getStoredUsername(email) ??
        clerkUser.username ??
        email.split("@")[0],
      handle: current?.handle ?? getHandle(email) ?? clerkUser.username ?? null,
      email,
      color: current?.color ?? getColor(email) ?? null,
      avatar: clerkAvatar ?? current?.avatar ?? getAvatar(email) ?? null,
      isOwner: role === "owner",
      role,
      verified: current?.verified ?? isVerified(email),
      redVerified: current?.redVerified ?? isRedVerified(email),
      status: current?.status ?? getProfileData(email).status ?? "offline",
      online: current?.online ?? false,
      createdAt: clerkUser.createdAt ?? current?.createdAt ?? null,
    });
  }

  return adminModerationFlags([...usersByEmail.values()]);
}

// Only admin responses include moderation flags; public channel lists stay unchanged.
function adminModerationFlags(users) {
  return users.map((user) => {
    const mute = getMute(user.email);
    const muted = !!mute && (mute.until === null || mute.until > Date.now());
    return { ...user, banned: isBanned(user.email), muted, muteUntil: muted ? mute.until : null, hidden: isHidden(user.email) };
  });
}

function paginateAdminUsers(users, request = {}) {
  const views = new Set(["all", "online", "muted", "banned", "hidden"]);
  const roles = new Set(["user", "mod", "admin", "owner"]);
  const view = views.has(request.view) ? request.view : "all";
  const role = roles.has(request.role) ? request.role : "all";
  const sort = ["newest", "online", "asc", "desc"].includes(request.sort) ? request.sort : "newest";
  const query = typeof request.query === "string" ? request.query.trim().toLocaleLowerCase() : "";
  const pageSizeValue = Number(request.pageSize);
  const pageSize = Number.isFinite(pageSizeValue) ? Math.max(10, Math.min(100, Math.floor(pageSizeValue))) : 50;
  const requestedPage = Number(request.page);
  const page = Number.isFinite(requestedPage) ? Math.max(1, Math.floor(requestedPage)) : 1;
  const selectedEmail = typeof request.selectedEmail === "string" ? normalizeEmail(request.selectedEmail) : null;
  const selectedUser = selectedEmail ? users.find(user => user.email === selectedEmail) ?? null : null;
  const counts = {
    all: users.length,
    online: users.filter(user => user.online).length,
    muted: users.filter(user => user.muted).length,
    banned: users.filter(user => user.banned).length,
    hidden: users.filter(user => user.hidden).length,
  };
  const visibleUsers = users.filter(user => {
    if (view === "online" && !user.online) return false;
    if (view === "muted" && !user.muted) return false;
    if (view === "banned" && !user.banned) return false;
    if (view === "hidden" && !user.hidden) return false;
    if (role !== "all" && user.role !== role) return false;
    if (query && !`${user.username} ${user.handle ?? ""} ${user.email}`.toLocaleLowerCase().includes(query)) return false;
    return true;
  });
  const byName = (a, b) =>
    (a.username || a.email).localeCompare(b.username || b.email, undefined, { sensitivity: "base", numeric: true }) ||
    a.email.localeCompare(b.email);
  visibleUsers.sort((a, b) => sort === "newest"
    ? (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || byName(a, b)
    : sort === "online"
      ? Number(b.online) - Number(a.online) || byName(a, b)
      : sort === "desc" ? -byName(a, b) : byName(a, b));
  const totalPages = Math.max(1, Math.ceil(visibleUsers.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const requestId = Number.isSafeInteger(request.requestId) ? request.requestId : null;
  return {
    users: visibleUsers.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    total: visibleUsers.length,
    totalUsers: users.length,
    page: currentPage,
    pageSize,
    totalPages,
    counts,
    requestId,
    selectedUser,
  };
}

const MAX_REACTION_EMOJI = 20;
const UNICODE_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\u200d\ufe0f\u20e3#*0-9])+$/u;

function isValidReactionEmoji(emoji) {
  if (typeof emoji !== "string" || !emoji || emoji.length > 32) return false;
  if (/^:[a-z0-9_]+:$/i.test(emoji)) return Object.hasOwn(getCustomEmoji(), emoji);
  return UNICODE_EMOJI.test(emoji) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(emoji);
}

function summarizeReactions(reactions, email) {
  const groups = new Map();
  for (const reaction of reactions || []) {
    if (reaction.email !== email && dmStore.hasBlock(email, reaction.email)) continue;
    let group = groups.get(reaction.emoji);
    if (!group) {
      group = { emoji: reaction.emoji, count: 0, users: [], me: false };
      groups.set(reaction.emoji, group);
    }
    group.count++;
    if (group.users.length < 20) group.users.push(reaction.username);
    if (reaction.email === email) group.me = true;
  }
  return [...groups.values()];
}

function summarizePoll(poll, email, authorEmail) {
  const counts = poll.options.map(() => 0);
  const voters = poll.options.map(() => []);
  let myVote = null;
  for (const vote of poll.votes) {
    if (!(vote.position in counts)) continue;
    counts[vote.position]++;
    if (vote.email === email) myVote = vote.position;
    if (poll.anonymous || voters[vote.position].length >= 20) continue;
    if (vote.email !== email && (dmStore.hasBlock(email, vote.email) || dmStore.hasBlock(vote.email, email))) continue;
    voters[vote.position].push(getStoredUsername(vote.email) || "deleted user");
  }
  return {
    anonymous: poll.anonymous,
    endsAt: poll.endsAt,
    ended: poll.endedAt != null || poll.endsAt <= Date.now(),
    total: counts.reduce((a, b) => a + b, 0),
    myVote,
    mine: !!authorEmail && authorEmail === email,
    options: poll.options.map((option, i) => ({
      position: option.position,
      text: option.text,
      count: counts[i],
      ...(poll.anonymous ? {} : { voters: voters[i] }),
    })),
  };
}

const POLL_DURATIONS = [3600000, 86400000, 259200000, 604800000];
const pollTimers = new Map();

function emitPollUpdate(messageId) {
  const message = getMessageById(messageId);
  const poll = message && getPoll(messageId);
  if (!poll) return;
  for (const s of io.sockets.sockets.values()) {
    if (s.currentDm || s.currentChannel !== message.channel) continue;
    if (message.ownerEmail && dmStore.hasBlock(s.userEmail, message.ownerEmail)) continue;
    s.emit("pollUpdate", { messageId, poll: summarizePoll(poll, s.userEmail, message.ownerEmail) });
  }
}

function schedulePollEnd(messageId, endsAt) {
  clearTimeout(pollTimers.get(messageId));
  pollTimers.set(messageId, setTimeout(() => {
    pollTimers.delete(messageId);
    if (endPoll(messageId, Date.now())) emitPollUpdate(messageId);
  }, Math.max(0, endsAt - Date.now())));
}

function cleanPollFields(payload) {
  const question = typeof payload.question === "string" ? payload.question.trim() : "";
  if (!question) throw actionError("a poll needs a question");
  if (question.length > 200) throw actionError("questions can be up to 200 characters");
  if (!Array.isArray(payload.options)) throw actionError("a poll needs 2 to 10 options");
  const options = payload.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter(Boolean);
  if (options.length < 2 || options.length > 10 || options.length !== payload.options.length) throw actionError("a poll needs 2 to 10 options");
  if (options.some((o) => o.length > 80)) throw actionError("options can be up to 80 characters");
  if (options.some((o) => /https?:\/\/|\/dm\/files\//i.test(o))) throw actionError("options can't contain links");
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw actionError("options must be different");
  if (!POLL_DURATIONS.includes(payload.duration)) throw actionError("choose when the poll ends");
  return { question, options, duration: payload.duration, anonymous: payload.anonymous === true };
}

async function createPollAs(socket, payload) {
  if (socket.currentDm || !socket.currentChannel) throw actionError("polls can only be posted in channels");
  const destination = socket.currentChannel;
  if (payload.channel !== destination) throw actionError("channel changed; please try again");
  const email = socket.userEmail;
  const role = getRole(email);
  if (isMuted(email) && role !== "owner") throw actionError("you can't post while muted", 403);
  const fields = cleanPollFields(payload);
  try {
    validateMessageContent(fields.question, null);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 400);
  }
  if (!checkRateLimit(email, "create-poll", 5, 60_000)) throw actionError("you're making polls too fast, slow down", 429);
  try {
    consumeMessageCooldown(email);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 429);
  }
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) throw actionError("chat is currently muted", 403);
  const blocked = channelPostingError(destination, role);
  if (blocked) throw actionError(blocked, 403);
  try {
    checkSlowmode(email, destination);
  } catch (error) {
    socket.emit("slowmodeWait", error.retryAfter);
    throw actionError(error.message, 429);
  }
  markSlowmode(email, destination);
  const endsAt = Date.now() + fields.duration;
  const stored = await deliverChannelMessage(
    { email, username: socket.username, role },
    { text: fields.question },
    destination,
    { poll: { anonymous: fields.anonymous, endsAt, options: fields.options } },
  );
  schedulePollEnd(stored.id, endsAt);
  return stored;
}

function pollForAction(socket, messageId) {
  const message = typeof messageId === "string" && messageId.length <= 80 ? getMessageById(messageId) : null;
  const poll = message && getPoll(messageId);
  if (!poll || socket.currentDm || message.channel !== socket.currentChannel) throw actionError("poll not found", 404);
  return { message, poll };
}

function votePollAs(socket, payload) {
  const email = socket.userEmail;
  const role = getRole(email);
  const { message, poll } = pollForAction(socket, payload.messageId);
  if (poll.endedAt != null || poll.endsAt <= Date.now()) throw actionError("this poll has ended");
  if (isMuted(email) && role !== "owner") throw actionError("you can't vote while muted", 403);
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) throw actionError("chat is muted", 403);
  if (message.ownerEmail && (dmStore.hasBlock(email, message.ownerEmail) || dmStore.hasBlock(message.ownerEmail, email))) {
    throw actionError("poll not found", 404);
  }
  const position = payload.position;
  if (position !== null && !poll.options.some((o) => o.position === position)) throw actionError("choose an option");
  if (!checkRateLimit(email, "poll-vote", 30, 60_000)) throw actionError("you're voting too fast, slow down", 429);
  setPollVote(message.id, email, position);
  emitPollUpdate(message.id);
}

function endPollAs(socket, payload) {
  const email = socket.userEmail;
  const { message, poll } = pollForAction(socket, payload.messageId);
  const staff = ["mod", "admin", "owner"].includes(getRole(email));
  if (message.ownerEmail !== email && !staff) throw actionError("only the author or staff can end this poll", 403);
  if (poll.endedAt != null || poll.endsAt <= Date.now()) throw actionError("this poll has ended");
  if (!endPoll(message.id, Date.now())) throw actionError("this poll has ended");
  clearTimeout(pollTimers.get(message.id));
  pollTimers.delete(message.id);
  if (message.ownerEmail !== email) recordStaffAction(socket, "endpoll", { target: message.id });
  emitPollUpdate(message.id);
}

function authorLook(email) {
  const { avatar, avatarRing, color, isToken, verified, redVerified } = userIdentity(email);
  return { avatar, avatarRing, color, isToken, verified, redVerified };
}

function channelMessageFor(message, email) {
  if (message.ownerEmail && dmStore.hasBlock(email, message.ownerEmail)) return null;
  const { ownerEmail, ...result } = message;
  if (ownerEmail && !result.system) Object.assign(result, authorLook(ownerEmail));
  result.reactions = summarizeReactions(message.reactions, email);
  const poll = getPoll(message.id);
  if (poll) result.poll = summarizePoll(poll, email, message.ownerEmail);
  if (result.replyTo) {
    const original = getMessageById(result.replyTo.id);
    if (original?.ownerEmail && dmStore.hasBlock(email, original.ownerEmail)) {
      result.replyTo = { id: result.replyTo.id, authorBlocked: true, username: "blocked", hidden: true };
    } else if (original?.ownerEmail && !original.system) {
      result.replyTo = { ...result.replyTo, ...authorLook(original.ownerEmail), poll: !!getPoll(original.id) };
    }
  }
  return result;
}

function emitAuthorProfile(email, previousHandle = null) {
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
const ROLE_VALUES = { user: 0, mod: 1, admin: 2, owner: 3 };

async function adminAction(req, res, run) {
  let payload;
  try {
    payload = await readJsonRequest(req, 16 * 1024);
  } catch {
    sendJson(res, 400, { error: "invalid request" });
    return;
  }
  const sess = getRequestUser(req);
  if (!sess) {
    sendJson(res, 403, { error: "forbidden" });
    return;
  }
  try {
    sendJson(res, 200, { success: true, ...(await run(sess, payload)) });
  } catch (error) {
    if (error.expose) sendJson(res, error.statusCode, { error: error.message });
    else {
      console.error(`${req.url} failed:`, error);
      sendJson(res, 500, { error: "internal server error" });
    }
  }
}

function actionError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode, expose: true });
}

function postingError(email, role) {
  if (isMuted(email) && role !== "owner") {
    const mute = getMute(email);
    return `you are muted${mute.until ? " until " + new Date(mute.until).toLocaleString() : ""} - reason: ${mute.reason}`;
  }
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) return "chat is currently muted";
  return null;
}

function mentionsFor(text, channel) {
  const roomIds = io.sockets.adapter.rooms.get(roomOf(channel)) ?? new Set();
  const onlineHandles = new Set([...roomIds]
    .map((id) => io.sockets.sockets.get(id)?.handle)
    .filter(Boolean));
  return [
    ...new Set(
      [...(text || "").matchAll(/@([a-zA-Z0-9_-]+)/g)]
        .map((m) => normalizeHandle(m[1]))
        .filter((h) => onlineHandles.has(h)),
    ),
  ];
}

async function deliverChannelMessage(sender, data, destination, { via = null, poll = null } = {}) {
  const timestamp = new Date().toISOString();
  const logText = (poll ? "[poll] " : "") + String(data.text || "[image]").replace(/[\r\n]+/g, " ");
  await appendFile(
    "messages.log",
    `${timestamp}: ${sender.email} (${sender.username})${via ? ` [${via}]` : ""}: ${logText}\n`,
  );
  const replyTo =
    typeof data.replyTo === "string" && getMessageById(data.replyTo)?.channel === destination
      ? data.replyTo
      : null;
  const message = {
    text: typeof data.text === "string" ? data.text : null,
    image: typeof data.image === "string" ? data.image : null,
    id: randomUUID(),
    ownerEmail: sender.email,
    username: sender.username,
    time: Date.now(),
    channel: destination,
    isToken: sender.role === "owner",
    color: getColor(sender.email) ?? null,
    avatar: getAvatar(sender.email) ?? null,
    verified: isVerified(sender.email),
    redVerified: isRedVerified(sender.email),
    replyTo,
    via,
  };
  message.mentions = mentionsFor(data.text, destination);
  if (poll) addPollMessage(message, poll);
  else addMessage(message);
  const stored = getMessageById(message.id);
  const searchable = (stored.text ?? "").replace(/\s+/g, " ").toLowerCase();
  for (const recipient of io.sockets.sockets.values()) {
    if (recipient.currentChannel !== destination) {
      if (recipient.userEmail && recipient.userEmail !== sender.email && !dmStore.hasBlock(recipient.userEmail, sender.email)) {
        recipient.emit("channelActivity", destination);
        if (recipient.currentChannel && recipient.keywords?.some((keyword) => searchable.includes(keyword.toLowerCase()))) {
          recipient.emit("keywordMessage", channelMessageFor(stored, recipient.userEmail));
        }
      }
      continue;
    }
    const publicMessage = channelMessageFor(stored, recipient.userEmail);
    if (publicMessage) recipient.emit("message", publicMessage);
  }
  return stored;
}

async function postChannelMessageAs(email, { channel, text, replyTo = null }, { via = null } = {}) {
  const role = getRole(email);
  const username = getStoredUsername(email);
  if (!username) throw actionError("set up your chat™ username on the web first", 403);
  if (typeof channel !== "string" || !channelExists(channel)) throw actionError("channel not found", 404);
  const blocked = postingError(email, role) || channelPostingError(channel, role);
  if (blocked) throw actionError(blocked, 403);
  if (typeof text !== "string" || !text.trim()) throw actionError("message is empty");
  if (text.startsWith("/")) throw actionError("slash commands can't be sent from here");
  try {
    validateMessageContent(text, null);
    consumeMessageCooldown(email);
    consumeSlowmode(email, channel);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 400);
  }
  return deliverChannelMessage({ email, username, role }, { text, replyTo }, channel, { via });
}

function reactToMessage(email, role, { messageId, emoji, mode = "toggle", channel = null }) {
  if (typeof messageId !== "string" || messageId.length > 80) throw actionError("message not found", 404);
  if (!isValidReactionEmoji(emoji)) throw actionError("use a single emoji or an existing :custom: emoji");
  if (!checkRateLimit(email, "reaction", 40, 60_000)) throw actionError("you're reacting too fast, slow down", 429);
  if (isMuted(email) && role !== "owner") throw actionError("you can't react while muted", 403);
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) throw actionError("chat is muted", 403);
  const message = getMessageById(messageId);
  if (!message || message.system || (channel && message.channel !== channel)) throw actionError("message not found", 404);
  if (message.ownerEmail && (dmStore.hasBlock(email, message.ownerEmail) || dmStore.hasBlock(message.ownerEmail, email))) {
    throw actionError("message not found", 404);
  }
  const already = getMessageReactions(messageId).some((r) => r.email === email && r.emoji === emoji);
  if ((mode === "add" && already) || (mode === "remove" && !already)) return already ? "added" : "removed";
  const result = toggleReaction(messageId, emoji, email, MAX_REACTION_EMOJI);
  if (result === "limit") throw actionError(`a message can have up to ${MAX_REACTION_EMOJI} different reactions`);
  const reactions = getMessageReactions(messageId);
  for (const s of io.sockets.sockets.values()) {
    if (s.currentDm || s.currentChannel !== message.channel) continue;
    if (message.ownerEmail && dmStore.hasBlock(s.userEmail, message.ownerEmail)) continue;
    s.emit("reactionUpdate", { messageId, reactions: summarizeReactions(reactions, s.userEmail) });
  }
  return result;
}

function applyStatus(email, status) {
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

function applyNameColor(email, input) {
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

function updateProfileAs(email, { bio, pronouns }) {
  if (bio !== undefined) setProfileBio(email, String(bio ?? "").slice(0, 300));
  if (pronouns !== undefined) setProfilePronouns(email, String(pronouns ?? "").slice(0, 40));
  refreshDmProfiles();
  forEachUserSocket(email, (s) => s.emit("savedProfile", getProfileData(email)));
  return getProfileData(email);
}

function renameUser(email, name) {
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

async function clerkIdFor(email) {
  for (const s of io.sockets.sockets.values()) {
    if (s.userEmail === email && s.clerkId) return s.clerkId;
  }
  const row = db.prepare("SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1").get(email);
  if (row?.clerk_id) return row.clerk_id;
  const list = await clerk.users.getUserList({ emailAddress: [email], limit: 1 });
  return list.data?.[0]?.id ?? null;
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

function syncClerkHandle(email, clerkUsername, { changedAt } = {}) {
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

async function setHandleAs(email, input, options = {}) {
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

function banUser(actorEmail, targetEmail, reason) {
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

function unbanUser(actorEmail, targetEmail) {
  if (!["admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
  if (!targetEmail) throw actionError("email required");
  removeIpBan(getBanIp(targetEmail));
  removeBan(targetEmail);
  notifyStaff("userUnbanned", targetEmail);
  emitAllUserLists();
  return {};
}

function kickUser(actorEmail, targetEmail, reason) {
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

function muteUser(actorEmail, targetEmail, durationMinutes, reason) {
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

function unmuteUser(actorEmail, targetEmail) {
  if (!["mod", "admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
  if (!targetEmail) throw actionError("email required");
  deleteMute(targetEmail);
  forEachUserSocket(targetEmail, (s) => s.emit("unmuted"));
  notifyStaff("userUnmuted", targetEmail);
  emitAllUserLists();
  return {};
}

function setUserHidden(actorEmail, targetEmail, hidden) {
  if (!["admin", "owner"].includes(getRole(actorEmail))) throw actionError("forbidden", 403);
  if (typeof targetEmail !== "string" || !targetEmail.trim()) throw actionError("email required");
  const email = normalizeEmail(targetEmail);
  if (hidden) setHidden(email);
  else removeHidden(email);
  emitAllUserLists();
  return {};
}

function deleteChannelMessageAs(actorEmail, messageId) {
  const message = typeof messageId === "string" ? getMessageById(messageId) : null;
  if (!message || message.system) throw actionError("message not found", 404);
  const isAuthor = message.ownerEmail === actorEmail;
  if (!isAuthor && !["mod", "admin", "owner"].includes(getRole(actorEmail))) {
    throw actionError("you can only delete your own messages", 403);
  }
  deleteMessage(message.id);
  io.to(roomOf(message.channel)).emit("messageDeleted", message.id);
  return { message, isAuthor };
}

const PIN_ROLES = ["mod", "admin", "owner"];
const MAX_TOPIC_LENGTH = 200;

function channelTopics() {
  return Object.fromEntries(listChannels().map((c) => [c.name, c.topic]));
}

function channelSettings() {
  return Object.fromEntries(listChannels().map((c) => [c.name, { posting: c.posting, slowmode: c.slowmode }]));
}

function channelPostingError(channel, role) {
  if (PIN_ROLES.includes(role) || getChannelPosting(channel) !== "staff") return null;
  return `only staff can post in #${channel}`;
}

function broadcastMessageUpdate(message) {
  for (const s of io.sockets.sockets.values()) {
    if (s.currentDm || s.currentChannel !== message.channel) continue;
    const visible = channelMessageFor(message, s.userEmail);
    if (visible) s.emit("messageUpdated", visible);
  }
}

function editChannelMessageAs(email, messageId, text, { channel = null } = {}) {
  const message = typeof messageId === "string" ? getMessageById(messageId) : null;
  if (!message || message.system || (channel && message.channel !== channel)) throw actionError("message not found", 404);
  if (message.ownerEmail !== email) throw actionError("you can only edit your own messages", 403);
  if (getPoll(message.id)) throw actionError("polls can't be edited");
  const role = getRole(email);
  const blocked = postingError(email, role) || channelPostingError(message.channel, role);
  if (blocked) throw actionError(blocked, 403);
  if (typeof text !== "string") throw actionError("message must be text");
  if (!text.trim() && !message.image) throw actionError("message is empty");
  if (text === (message.text ?? "")) return message;
  if (!checkRateLimit(email, "edit-message", 20, 60_000)) throw actionError("you're editing too fast, slow down", 429);
  try {
    validateMessageContent(text, null);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 400);
  }
  editMessageText(message.id, text.trim() ? text : null, mentionsFor(text, message.channel), email);
  appendFile("messages.log",
    `${new Date().toISOString()}: ${email} (${message.username}) [edit ${message.id}]: ${text.replace(/[\r\n]+/g, " ")}\n`,
  ).catch((error) => console.error("failed to log message edit:", error));
  const updated = getMessageById(message.id);
  broadcastMessageUpdate(updated);
  return updated;
}

function setMessagePinnedAs(email, messageId, pinned, { channel = null } = {}) {
  if (!PIN_ROLES.includes(getRole(email))) throw actionError("only moderators can pin messages", 403);
  const message = typeof messageId === "string" ? getMessageById(messageId) : null;
  if (!message || message.system || (channel && message.channel !== channel)) throw actionError("message not found", 404);
  if (message.pinned === !!pinned) return message;
  if (pinned) {
    for (const previous of getPinnedMessages(message.channel)) {
      setMessagePinned(previous.id, null);
      broadcastMessageUpdate(getMessageById(previous.id));
    }
  }
  setMessagePinned(message.id, pinned ? email : null);
  const updated = getMessageById(message.id);
  broadcastMessageUpdate(updated);
  io.to(roomOf(message.channel)).emit("pinsChanged", message.channel);
  return updated;
}

function channelHistoryFor(channel, email) {
  return getHistory(channel).map(message => channelMessageFor(message, email)).filter(Boolean);
}

function emitUserList() {
  const users = buildUserList(null);
  for (const socket of io.sockets.sockets.values()) {
    if (!socket.currentChannel) continue;
    socket.emit("userlist", users.map(({ email, ...user }) => {
      if (canViewProfile(socket.userEmail, email, dmStore.hasBlock)) return user;
      if (dmStore.hasBlock(socket.userEmail, email)) return { username: user.username, blockedByMe: true, online: user.online };
      return { username: user.username, unavailable: true, online: user.online };
    }));
  }

  for (const [, s] of io.sockets.sockets) {
    if (
      ["admin", "owner"].includes(s.userRole) &&
      s.username &&
      s.currentChannel
    ) {
      s.emit("adminUsersChanged");
      s.emit('uRole', getRole(s.userEmail))
    }
  }
}

function announceProfileChange(email) {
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

function setCustomStatusFor(email, payload) {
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

function clearCustomStatusFor(email) {
  clearCustomStatus(email);
  announceProfileChange(email);
  return { customStatus: null };
}

function clearUserCustomStatus(actorEmail, targetEmail) {
  moderationTarget(actorEmail, targetEmail, "clear the status of", ["mod", "admin", "owner"]);
  return clearCustomStatusFor(targetEmail);
}

const PROFILE_BADGE_LIMIT = 12;
const PICKED_BADGE_LIMIT = 6;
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

function publicProfileBadges(email) {
  return getProfileBadges(email).filter(badge => !badge.hidden)
    .map(({ id, label, emoji, color }) => ({ id, label, emoji, color }));
}

function ownBadgeState(email) {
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

function addUserProfileBadge(actorEmail, targetEmail, input) {
  const target = profileBadgeTarget(actorEmail, targetEmail);
  const badge = parseBadge(input);
  if (countGivenProfileBadges(target) >= PROFILE_BADGE_LIMIT) throw actionError(`a profile can have at most ${PROFILE_BADGE_LIMIT} staff badges`);
  const id = addProfileBadge(target, badge, actorEmail);
  announceBadgeChange(target);
  return { badge: { id, ...badge }, badges: getProfileBadges(target) };
}

function removeUserProfileBadge(actorEmail, targetEmail, id) {
  const target = profileBadgeTarget(actorEmail, targetEmail);
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const removed = removeProfileBadge(target, id);
  if (!removed) throw actionError("badge not found", 404);
  announceBadgeChange(target);
  return { badge: removed, badges: getProfileBadges(target) };
}

function pickOwnCatalogBadge(email, catalogId) {
  if (!Number.isInteger(catalogId)) throw actionError("pick a badge from the list");
  if (countPickedProfileBadges(email) >= PICKED_BADGE_LIMIT) throw actionError(`you can pick at most ${PICKED_BADGE_LIMIT} badges`);
  const result = pickCatalogBadge(email, catalogId);
  if (result.error === "missing") throw actionError("that badge isn't available anymore", 404);
  if (result.error === "duplicate") throw actionError("you already have that badge");
  announceBadgeChange(email);
  return ownBadgeState(email);
}

function removeOwnCatalogBadge(email, id) {
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const badge = getProfileBadge(email, id);
  if (!badge) throw actionError("badge not found", 404);
  if (badge.catalogId == null) throw actionError("staff badges can be hidden but not removed");
  removeProfileBadge(email, id);
  announceBadgeChange(email);
  return ownBadgeState(email);
}

function setOwnBadgeHidden(email, id, hidden) {
  if (!Number.isInteger(id) || typeof hidden !== "boolean") throw actionError("invalid badge");
  if (!setProfileBadgeHidden(email, id, hidden)) throw actionError("badge not found", 404);
  announceBadgeChange(email);
  return ownBadgeState(email);
}

function setOwnBadgeOrder(email, ids) {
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

function addCatalogEntry(actorEmail, input) {
  catalogAdmin(actorEmail);
  const badge = parseBadge(input);
  if (catalogLabelTaken(badge.label)) throw actionError("a catalog badge with that label already exists");
  if (listBadgeCatalog().length >= BADGE_CATALOG_LIMIT) throw actionError(`the catalog can hold at most ${BADGE_CATALOG_LIMIT} badges`);
  const id = addCatalogBadge(badge, actorEmail);
  broadcastCatalog();
  return { badge: { id, ...badge }, catalog: listBadgeCatalog() };
}

function updateCatalogEntry(actorEmail, id, input) {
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

function deleteCatalogEntry(actorEmail, id) {
  catalogAdmin(actorEmail);
  if (!Number.isInteger(id)) throw actionError("badge id required");
  const result = deleteCatalogBadge(id);
  if (!result) throw actionError("badge not found", 404);
  broadcastCatalog(result.holders);
  return { badge: result.entry, removedFrom: result.holders.length, catalog: listBadgeCatalog() };
}

function customStatusFor(email, { includeHidden = false } = {}) {
  if (!email) return null;
  if (!includeHidden && isInvisible(email)) return null;
  return activeCustomStatus(getProfileData(email), Date.now());
}

function deleteBannerObject(key) {
  if (!key || !key.startsWith("banners/") || !process.env.AWS_S3_BUCKET) return Promise.resolve();
  return s3.send(new DeleteObjectCommand({ Bucket: process.env.AWS_S3_BUCKET, Key: key }))
    .catch((error) => console.error("failed to delete banner:", key, error));
}

// Clerk is the source of truth for session lifetime. Our SQLite session lives
// independently, so a Clerk session that expires (or is revoked) would leave
// the chat session valid forever. Reconcile by checking the Clerk session's
// status; cache results briefly so reconnect storms don't hammer the API.
const clerkSessionCache = new Map(); // sid -> { active, checkedAt }
const CLERK_SESSION_TTL = 60 * 1000;
async function isClerkSessionActive(sid) {
  const cached = clerkSessionCache.get(sid);
  if (cached && Date.now() - cached.checkedAt < CLERK_SESSION_TTL)
    return cached.active;
  let active;
  try {
    const s = await clerk.sessions.getSession(sid);
    active = s.status === "active";
  } catch (e) {
    // 404 → session no longer exists (expired/removed). Treat any hard 4xx as
    // inactive; on transient/unknown errors fail open so we don't lock users
    // out during a Clerk outage.
    if (e?.status === 404) active = false;
    else if (e?.status >= 400 && e?.status < 500) active = false;
    else {
      console.error("clerk session check failed:", e);
      active = true;
    }
  }
  clerkSessionCache.set(sid, { active, checkedAt: Date.now() });
  return active;
}

io.use(async (socket, next) => {
  const origin = socket.handshake.headers.origin;
  if (origin && !["http://localhost:3000", "http://127.0.0.1:3000", "https://chattm.app", "https://beta.chattm.app"].includes(origin)) {
    return next(new Error("unauthorized origin"));
  }
  const ip = getClientIp(socket.handshake);
  if (!checkRateLimit(ip, "connect", 20, 60 * 1000))
    return next(new Error("rate limited"));
  const sessionId = parseCookies({ headers: socket.handshake.headers }).session;
  const user = getSession(sessionId);
  if (!user) return next(new Error("not authenticated"));
  socket.appSessionId = sessionId;
  // A user whose Clerk session has expired or been revoked loses the chat session too.
  // loses the chat session too
  if (user.clerkSessionId && user.clerkId) {
    if (!(await isClerkSessionActive(user.clerkSessionId))) {
      deleteSession(sessionId);
      return next(new Error("session expired"));
    }
  }
  if (isBanned(user.email)) {
    const err = new Error("banned");
    err.data = { reason: getBanReason(user.email) || "no reason given" };
    return next(err);
  }
  if (isIpBanned(ip)) return next(new Error("banned"));

  if (!user.clerkSessionId || !user.clerkId) {
    deleteSession(sessionId);
    return next(new Error("not authenticated"));
  }
  socket.userEmail = user.email;
  socket.clerkId = user.clerkId ?? null;
  socket.clerkSessionId = user.clerkSessionId ?? null;
  socket.userRole = getRole(user.email);
  socket.username = null;
  if (maintenance && !canBypassMaintenance(socket.userRole)) {
    return next(new Error("maintenance"));
  }
  next();
});

function banIpFor(email) {
  for (const [, s] of io.sockets.sockets) {
    if (s.userEmail === email && s.userIP) return s.userIP;
  }
  return getLastIpByEmail(email);
}

function findSocketByHandle(name) {
  const handle = normalizeHandle(name);
  for (const [, s] of io.sockets.sockets) {
    if (s.handle && s.handle === handle) return s;
  }
  return null;
}

function emitToUser(email, event, ...args) {
  for (const [, s] of io.sockets.sockets) {
    if (s.userEmail === email) s.emit(event, ...args);
  }
}

function setUserColorEverywhere(email, color) {
  if (color) setColor(email, color);
  else deleteColor(email);
  forEachUserSocket(email, (s) => {
    s.cachedColor = color;
    s.emit("colorChanged", color);
  });
  emitAuthorProfile(email);
}

function forEachUserSocket(email, callback) {
  for (const [, s] of io.sockets.sockets) {
    if (s.userEmail === email) callback(s);
  }
}

function notifyVerificationChange(email, previous, kind = "regular") {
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

function validateMessageContent(text, image) {
  const invalid = message => { throw Object.assign(new Error(message), { statusCode: 400 }); };
  if (typeof text !== "string") invalid("message must be text");
  if (text.length > MAX_MESSAGE_LENGTH) invalid(`message is too long (max ${MAX_MESSAGE_LENGTH} characters)`);
  if (image != null && typeof image !== "string") invalid("invalid media");
  if (containsBlockedLink(text) || isBlockedImageUrl(image)) {
    invalid("media links from unapproved sites aren't allowed, please use the direct upload function or an approved site");
  }
}

function consumeMessageCooldown(email) {
  const role = getRole(email);
  const bypass = ["mod", "admin", "owner"].includes(role) || isRedVerified(email);
  const now = Date.now();
  if (!bypass && lastmessage[email] && now - lastmessage[email] < msgcooldown) {
    throw Object.assign(new Error("slow down"), { statusCode: 429 });
  }
  lastmessage[email] = now;
}

const SLOWMODE_VALUES = [0, 5, 10, 30, 60, 300, 900];
const slowmodeUntil = new Map();

function skipsSlowmode(email) {
  return ["mod", "admin", "owner"].includes(getRole(email));
}

function checkSlowmode(email, channel) {
  if (skipsSlowmode(email)) return;
  const key = `${channel}\n${email}`;
  const remaining = (slowmodeUntil.get(key) ?? 0) - Date.now();
  if (remaining <= 0) {
    slowmodeUntil.delete(key);
    return;
  }
  const retryAfter = Math.ceil(remaining / 1000);
  throw Object.assign(new Error(`you can send again in ${retryAfter}s`), { statusCode: 429, retryAfter });
}

function markSlowmode(email, channel) {
  const seconds = getChannelSlowmode(channel);
  if (!seconds || skipsSlowmode(email)) return;
  slowmodeUntil.set(`${channel}\n${email}`, Date.now() + seconds * 1000);
}

function consumeSlowmode(email, channel) {
  checkSlowmode(email, channel);
  markSlowmode(email, channel);
}

const userIdentity = email => {
  const badges = shownBadges(email, { owner: getRole(email) === "owner", verified: isVerified(email), redVerified: isRedVerified(email) });
  return { username: getStoredUsername(email) || "deleted user", handle: getHandle(email), avatar: getAvatar(email) || null,
    avatarRing: getProfileData(email).avatarRing, color: getColor(email) || null, verified: badges.verified, redVerified: badges.redVerified, isToken: badges.isOwner };
};

const sessionAllowed = user => !isIpBanned(user.ip) && (!user.clerkSessionId || clerkSessionCache.get(user.clerkSessionId)?.active !== false);

const directMessages = createDmService({
  store: dmStore, io, getSession, getRequestUser, getRole, isBanned, isMuted, invisible: isInvisible,
  getEmailByHandle, checkRateLimit, validateContent: validateMessageContent,
  consumeCooldown: consumeMessageCooldown, s3, getReportById,
  privateBucket: () => process.env.AWS_S3_PRIVATE_BUCKET && process.env.AWS_S3_PRIVATE_BUCKET !== process.env.AWS_S3_BUCKET
    ? process.env.AWS_S3_PRIVATE_BUCKET : null,
  sessionAllowed,
  ensureSessionActive: user => !user.clerkSessionId || isClerkSessionActive(user.clerkSessionId),
  canMessage: (from, to) => {
    const { dmPrivacy } = getUserSettings(to);
    if (dmPrivacy === "everyone" || ["mod", "admin", "owner"].includes(getRole(from))) return true;
    if (dmPrivacy === "verified") return isVerified(from) || isRedVerified(from);
    return false;
  },
  identity: userIdentity,
  blockChanged(email) {
    const channels = new Set();
    forEachUserSocket(email, socket => {
      if (socket.currentChannel) {
        socket.emit("history", channelHistoryFor(socket.currentChannel, email));
        channels.add(socket.currentChannel);
      }
      socket.emit("blockStateChanged");
    });
    for (const channel of channels) emitUserList(channel);
    privateChannels.refreshOpen(email);
  },
  peerProfile: email => {
    const profile = getProfileData(email);
    return { pronouns: profile.pronouns || "", status: isInvisible(email) ? "offline" : profile.status || "online",
      online: !isInvisible(email) && [...io.sockets.sockets.values()].some(socket => socket.userEmail === email && socket.username) };
  },
  leaveChannel(socket) {
    leavePublicChannel(socket);
    privateChannels.clearCurrent(socket);
  },
});

function leavePublicChannel(socket) {
  const previous = socket.currentChannel;
  if (previous) {
    socket.to(roomOf(previous)).emit("stopTyping", socket.username);
    socket.leave(roomOf(previous));
    socket.currentChannel = null;
    emitUserList(previous);
  }
}

const privateChannels = createPrivateChannelService({
  store: pcStore, io, getSession, isBanned, getRole, identity: userIdentity, getEmailByHandle, searchHandles,
  hasBlock: (a, b) => dmStore.hasBlock(a, b),
  allowsInvites: email => getUserSettings(email).allowChannelInvites,
  sessionAllowed, postingError, checkRateLimit, invisible: isInvisible,
  validateContent: validateMessageContent, consumeCooldown: consumeMessageCooldown,
  isValidReactionEmoji, maxReactions: MAX_REACTION_EMOJI, summarizeReactions,
  leaveChannel: leavePublicChannel,
  stopDmTyping: socket => directMessages.stopTyping(socket),
  audit(email, action, channelId) {
    try {
      addActionLog({
        actorEmail: email,
        actorUsername: getStoredUsername(email),
        actorRole: getRole(email),
        action,
        category: "content",
        target: channelId,
        outcome: "success",
        details: {},
      });
    } catch (error) {
      console.error("failed to record private channel action:", error);
    }
  },
});
function mcpMessage(message, email) {
  return {
    id: message.id,
    channel: message.channel,
    author: message.ownerEmail === email ? `${message.username} (you)` : message.username,
    sent_at: new Date(message.time).toISOString(),
    text: message.text ?? "",
    image: message.image ?? null,
    reply_to: (typeof message.reply_to === "string" ? message.reply_to : message.replyTo?.id) ?? null,
    sent_through_mcp: message.via === "mcp",
    edited: (message.edited_at ?? message.editedAt) != null,
  };
}

function visibleChannelMessages(rows, email) {
  return rows
    .map((row) => ({ ...row, ownerEmail: row.owner_email ?? row.ownerEmail ?? null }))
    .filter((row) => !row.ownerEmail || !dmStore.hasBlock(email, row.ownerEmail))
    .map((row) => {
      const reactions = summarizeReactions(getMessageReactions(row.id), email)
        .map(({ emoji, count, me }) => ({ emoji, count, reacted_by_you: me }));
      return { ...mcpMessage(row, email), ...(reactions.length ? { reactions } : {}) };
    });
}

const mcpService = createMcpService({
  clerk,
  publishableKey: process.env.CLERK_PUBLISHABLE_KEY,
  secretKey: process.env.CLERK_SECRET_KEY,
  checkRateLimit,
  actions: {
    postChannelMessageAs, reactToMessage, deleteChannelMessageAs, editChannelMessageAs, renameUser, updateProfileAs,
    applyStatus, applyNameColor, muteUser, unmuteUser, kickUser, banUser, unbanUser, setUserHidden,
  },
  data: {
    role: (email) => getRole(email),
    isBanned: (email) => isBanned(email),
    settings: (email) => getUserSettings(email),
    setSettings: (email, change) => setUserSettings(email, change),
    connection: (email, clientId) => getMcpConnection(email, clientId),
    recordUse: (email, clientId, name) => recordMcpUse(email, clientId, name),
    username: (email) => getStoredUsername(email),
    handle: (email) => getHandle(email),
    emailForHandle: (name) => getEmailByHandle(name),
    setHandle: (email, name) => setHandleAs(email, name),
    audit(ctx, action, target, details, outcome = "success") {
      try {
        addActionLog({
          actorEmail: ctx.email,
          actorUsername: getStoredUsername(ctx.email),
          actorRole: getRole(ctx.email),
          action,
          category: action.startsWith("message.") ? "content" : "moderation",
          target,
          outcome,
          details: { source: "MCP", client: ctx.clientName || ctx.clientId, ...details },
        });
      } catch (error) {
        console.error("failed to record MCP action:", error);
      }
    },
    myProfile(email) {
      const profile = getProfileData(email);
      const settings = getUserSettings(email);
      return {
        username: getHandle(email),
        display_name: getStoredUsername(email),
        role: getRole(email),
        verified: isVerified(email),
        red_verified: isRedVerified(email),
        pronouns: profile.pronouns || "",
        bio: profile.bio || "",
        status: profile.status || "online",
        name_color: getColor(email) || "default",
        who_can_message: settings.dmPrivacy,
        show_last_seen: settings.showLastSeen,
      };
    },
    channels: () => listChannels().map((channel) => ({ name: channel.name, topic: channel.topic })),
    readChannel(email, channel, { limit, before }) {
      if (!channelExists(channel)) throw actionError("channel not found", 404);
      const beforeTime = before ? getMessageById(before)?.time ?? null : null;
      if (before && beforeTime === null) throw actionError("before_message_id not found", 404);
      return { channel, messages: visibleChannelMessages(getChannelMessages(channel, { before: beforeTime, limit }), email) };
    },
    search(email, query, { channel, limit }) {
      if (channel && !channelExists(channel)) throw actionError("channel not found", 404);
      return { query, results: visibleChannelMessages(searchMessages(query, { channel: channel ?? null, limit, viewerEmail: email }), email) };
    },
    onlineUsers: (email) => buildUserList(null)
      .filter((user) => user.online && canViewProfile(email, user.email, dmStore.hasBlock))
      .map((user) => ({ username: user.handle, display_name: user.username, status: user.status, role: user.role })),
    userProfile(email, name) {
      const target = getEmailByHandle(name);
      if (!target) throw actionError(`no user called ${name}`, 404);
      if (dmStore.hasBlock(email, target)) return { username: getHandle(target), display_name: getStoredUsername(target), blocked_by_you: true };
      if (!canViewProfile(email, target, dmStore.hasBlock)) return { username: getHandle(target), display_name: getStoredUsername(target), unavailable: true };
      const profile = getProfileData(target);
      const invisible = isInvisible(target);
      const online = !invisible && [...io.sockets.sockets.values()].some((s) => s.userEmail === target && s.username);
      const showLastSeen = target === email || getUserSettings(target).showLastSeen;
      return {
        username: getHandle(target),
        display_name: getStoredUsername(target),
        role: getRole(target),
        verified: isVerified(target),
        red_verified: isRedVerified(target),
        pronouns: profile.pronouns || "",
        bio: profile.bio || "",
        status: invisible ? "offline" : profile.status || "online",
        online,
        last_seen: !online && !invisible && showLastSeen && profile.lastSeen ? new Date(profile.lastSeen).toISOString() : null,
      };
    },
    conversations: (email) => directMessages.api.list(email).map((conversation) => ({
      with: conversation.peer.handle ?? conversation.peer.username,
      unread: conversation.unread,
      blocked_by_you: conversation.blockedByMe,
      messaging_blocked: conversation.blocked,
      last_activity: new Date(conversation.updatedAt).toISOString(),
    })),
    readConversation(email, name) {
      const conversation = directMessages.api.list(email)
        .find((c) => c.peer.handle && c.peer.handle === normalizeHandle(name));
      if (!conversation) throw actionError(`you don't have a conversation with ${name}`, 404);
      return {
        with: conversation.peer.handle ?? conversation.peer.username,
        messages: directMessages.api.history(email, conversation.id).map((message) => ({
          id: message.id,
          author: message.mine ? "you" : message.authorBlocked ? "blocked" : message.handle ? `${message.username} (@${message.handle})` : message.username,
          sent_at: new Date(message.time).toISOString(),
          text: message.authorBlocked ? "" : message.text ?? "",
          image: message.authorBlocked ? null : message.image ?? null,
          reply_to: message.replyTo?.id ?? null,
          sent_through_mcp: message.via === "mcp",
        })),
      };
    },
    sendDirectMessage(email, name, text, replyTo) {
      const existing = directMessages.api.list(email)
        .find((c) => c.peer.handle && c.peer.handle === normalizeHandle(name));
      const conversation = existing || directMessages.api.open(email, name);
      const sent = directMessages.api.send(email, { conversationId: conversation.id, text, replyTo: replyTo ?? null }, { via: "mcp" });
      return { sent: true, to: conversation.peer.handle ?? conversation.peer.username, message_id: sent.messageId };
    },
    listPrivateChannels: (email) => privateChannels.api.list(email).map((channel) => ({
      channel_id: channel.id,
      name: channel.name,
      topic: channel.topic,
      rank: channel.rank,
      unread: channel.unread,
    })),
    readPrivateChannel(email, channelId) {
      const channel = privateChannels.api.list(email).find((c) => c.id === channelId);
      const messages = privateChannels.api.history(email, channelId);
      return {
        channel_id: channelId,
        name: channel?.name ?? null,
        messages: messages.map((message) => ({
          id: message.id,
          author: message.system ? null : message.mine ? "you" : message.authorBlocked ? "blocked" : message.username,
          system: message.system,
          sent_at: new Date(message.time).toISOString(),
          text: message.authorBlocked ? "" : message.text ?? "",
          image: message.authorBlocked ? null : message.image ?? null,
          reply_to: message.replyTo?.id ?? null,
          sent_through_mcp: message.via === "mcp",
          edited: message.editedAt != null,
        })),
      };
    },
    sendPrivateMessage(email, channelId, text, replyTo) {
      const sent = privateChannels.api.send(email, { channelId, text, replyTo: replyTo ?? null }, { via: "mcp" });
      return { sent: true, channel_id: channelId, message_id: sent.messageId };
    },
    moderationInfo(target) {
      const mute = getMute(target);
      const muted = !!mute && (mute.until === null || mute.until > Date.now());
      return {
        username: getHandle(target),
        display_name: getStoredUsername(target),
        role: getRole(target),
        banned: isBanned(target),
        ban_reason: isBanned(target) ? getBanReason(target) : null,
        muted,
        mute_reason: muted ? mute.reason : null,
        muted_until: muted && mute.until ? new Date(mute.until).toISOString() : null,
        hidden: isHidden(target),
        online: [...io.sockets.sockets.values()].some((s) => s.userEmail === target && s.username),
      };
    },
    reports: (options) => getReports({ ...options, pageSize: 50 }),
    report(id) {
      const report = getReportById(id);
      if (!report) throw actionError("report not found", 404);
      return directMessages.staffReport(report);
    },
    setReportStatus(ctx, id, status) {
      const report = getReportById(id);
      if (!report) throw actionError("report not found", 404);
      if (report.status === status) return { report_id: id, status };
      const updated = updateReportStatus(id, status);
      const actionName = status === "open" ? "report.reopen" : status === "resolved" ? "report.resolve" : "report.dismiss";
      recordReportAction({ email: ctx.email }, ctx.role, actionName, report.targetUsername || `report #${id}`, "success",
        { reportId: id, previousStatus: updated.previousStatus, status, source: "MCP", client: ctx.clientName || ctx.clientId });
      return { report_id: id, status };
    },
    addReportNote(ctx, id, note) {
      const report = getReportById(id);
      if (!report) throw actionError("report not found", 404);
      const added = addReportNote(id, {
        actorEmail: ctx.email,
        actorUsername: getStoredUsername(ctx.email) || ctx.email.split("@")[0],
        actorRole: ctx.role,
        note: note.trim(),
      });
      recordReportAction({ email: ctx.email }, ctx.role, "report.note", report.targetUsername || `report #${id}`, "success",
        { reportId: id, noteId: added.id, source: "MCP", client: ctx.clientName || ctx.clientId });
      return { report_id: id, note_id: added.id };
    },
  },
});

function refreshDmProfiles() {
  const emails = new Set([...io.sockets.sockets.values()].map(socket => socket.userEmail));
  for (const email of emails) directMessages.update(email);
}

const isJsonPreference = (value) => {
  if (value.length > 8000) return false;
  try {
    const parsed = JSON.parse(value);
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
};
const isFlagPreference = (value) => value === "true" || value === "false";
const PREFERENCE_CHECKS = new Map([
  ["theme", (value) => ["dark", "light", "system"].includes(value)],
  ["accent", (value) => /^[a-z]{1,20}$/.test(value)],
  ["textSize", (value) => ["small", "default", "large"].includes(value)],
  ["density", (value) => ["grouped", "separate", "compact"].includes(value)],
  ["notificationSound", (value) => ["beep", "chime", "pop"].includes(value)],
  ["notificationVolume", (value) => /^\d{1,3}$/.test(value) && Number(value) <= 100],
  ...["clock24", "reduceMotion", "highContrast", "dataSaver", "showReactions", "tooltipsHidden", "showCharCounter", "soundMentions", "soundDms", "tabUnread"]
    .map((key) => [key, isFlagPreference]),
  ...["quietHours", "mutedChannels", "quickReactions"].map((key) => [key, isJsonPreference]),
]);

io.on("connection", (socket) => {
  socket.userIP = getClientIp(socket.handshake);
  console.log(`${socket.userEmail} connected`);
  if (!isInvisible(socket.userEmail)) setLastSeen(socket.userEmail);
  // everyone starts in the default channel
  socket.currentChannel = "main";
  socket.join(roomOf("main"));
  // send emoji map before history so shortcodes render correctly
  socket.emit("emoji", getCustomEmoji());
  socket.emit(
    "channels",
    listChannels().map((c) => c.name),
  );
  socket.emit("channelTopics", channelTopics());
  socket.emit("channelSettings", channelSettings());
  socket.keywords = getKeywords(socket.userEmail);
  socket.emit("keywords", socket.keywords);
  socket.emit("preferences", getPreferences(socket.userEmail));
  // strip ownerEmail before sending history to client
  socket.emit(
    "history",
    channelHistoryFor(socket.currentChannel, socket.userEmail),
  );
  socket.emit("init", {
    verified: isVerified(socket.userEmail),
    redVerified: isRedVerified(socket.userEmail),
    isOwner: ["owner"].includes(socket.userRole),
    role: socket.userRole ?? 'user',
    badgeDisplay: getUserSettings(socket.userEmail).badgeDisplay,
    chatMuted,
    currentChannel: socket.currentChannel,
    uMuted: isMuted(socket.userEmail) ? getMute(socket.userEmail) : null,
    color: getColor(socket.userEmail),
  });
  if (status) socket.emit("status", status);
  // check blocked colors on connect
  const currentColor = getColor(socket.userEmail);
  if (currentColor && isBlockedColor(currentColor)) {
    deleteColor(socket.userEmail);
  }

  const saved = getStoredUsername(socket.userEmail);
  if (saved) socket.username = saved;
  const handleRecord = getHandleRecord(socket.userEmail) ?? (saved ? { handle: ensureHandle(socket.userEmail, saved), confirmed: 0 } : null);
  socket.handle = handleRecord?.handle ?? null;
  socket.handleConfirmed = !!handleRecord?.confirmed;
  socket.emit("savedHandle", { handle: socket.handle, confirmed: socket.handleConfirmed });
  socket.emit("savedUsername", saved);
  emitOnlineUserCount();
  socket.cachedAvatar = getAvatar(socket.userEmail);
  socket.cachedColor = getColor(socket.userEmail);
  socket.cachedVerified = isVerified(socket.userEmail);
  socket.cachedRedVerified = isRedVerified(socket.userEmail);
  socket.cachedStatus = getProfileData(socket.userEmail).status ?? "online";
  socket.emit("savedAvatar", socket.cachedAvatar);
  socket.emit("savedProfile", getProfileData(socket.userEmail));
  socket.emit("verificationNotifications", getVerificationNotifications(socket.userEmail));
  socket.on("dismissVerificationNotification", (id, acknowledge) => {
    const user = getSession(socket.appSessionId);
    if (!user || user.email !== socket.userEmail) {
      if (typeof acknowledge === "function") acknowledge({ success: false, error: "session expired" });
      return;
    }
    if (typeof id !== "string" || id.length > 80 || !checkRateLimit(user.email, "dismiss-verification", 100, 60_000)) {
      if (typeof acknowledge === "function") acknowledge({ success: false, error: "could not dismiss notification" });
      return;
    }
    try {
      dismissVerificationNotification(user.email, id);
      emitToUser(user.email, "verificationNotificationDismissed", id);
      if (typeof acknowledge === "function") acknowledge({ success: true });
    } catch {
      if (typeof acknowledge === "function") acknowledge({ success: false, error: "could not dismiss notification" });
    }
  });
  directMessages.attach(socket);
  privateChannels.attach(socket);
  try {
    privateChannels.joinRooms(socket);
  } catch (error) {
    if (!error.statusCode) console.error("private channel rooms failed:", error);
  }
  refreshDmProfiles();
  emitUserList();

  socket.on("setStatus", (status) => {
    try {
      applyStatus(socket.userEmail, status);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setBio", (bio) => {
    const b = String(bio ?? "").slice(0, 300);
    setProfileBio(socket.userEmail, b);
    announceProfileChange(socket.userEmail);
  });

  socket.on("setProfileAppearance", (payload) => {
    try {
      if (!checkRateLimit(socket.userEmail, "set-appearance", 30, 60_000)) throw actionError("you're changing your profile too fast, slow down", 429);
      const input = payload && typeof payload === "object" ? payload : {};
      const theme = input.theme === undefined ? undefined : validateTheme(input.theme, themePresetIds);
      const nameplate = input.nameplate === undefined ? undefined : validateProfileStyle(input.nameplate, themePresetIds, "nameplate");
      const avatarRing = input.avatarRing === undefined ? undefined : validateProfileStyle(input.avatarRing, themePresetIds, "avatar ring");
      const bannerFocus = input.bannerFocus && typeof input.bannerFocus === "object"
        ? validateFocus(input.bannerFocus.x, input.bannerFocus.y)
        : undefined;
      if (theme) setProfileTheme(socket.userEmail, theme);
      if (nameplate !== undefined) setProfileNameplate(socket.userEmail, nameplate);
      if (avatarRing !== undefined) {
        setProfileAvatarRing(socket.userEmail, avatarRing);
        refreshDmProfiles();
        emitAuthorProfile(socket.userEmail);
      }
      if (bannerFocus) setProfileBannerFocus(socket.userEmail, bannerFocus.x, bannerFocus.y);
      announceProfileChange(socket.userEmail);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setCustomStatus", (payload, acknowledge) => {
    const reply = typeof acknowledge === "function" ? acknowledge : null;
    try {
      setCustomStatusFor(socket.userEmail, payload);
      if (reply) reply({ success: true });
    } catch (error) {
      const message = error.expose ? error.message : "couldn't save your status";
      if (!error.expose) console.error("setCustomStatus failed:", error);
      if (reply) reply({ success: false, error: message });
      else socket.emit("commandError", message, "error");
    }
  });

  socket.on("clearCustomStatus", () => {
    if (!checkRateLimit(socket.userEmail, "custom-status", 20, 60_000)) {
      socket.emit("commandError", "you're changing your status too fast, slow down", "error");
      return;
    }
    clearCustomStatusFor(socket.userEmail);
  });

  socket.on("removeBanner", async () => {
    const removedKey = clearProfileBanner(socket.userEmail);
    await deleteBannerObject(removedKey);
    announceProfileChange(socket.userEmail);
  });

  socket.on("setBadgeDisplay", (input) => {
    try {
      if (!checkRateLimit(socket.userEmail, "set-badge", 20, 60_000)) throw actionError("you're changing badges too fast, slow down", 429);
      if (input !== null && !BADGE_DISPLAY_VALUES.includes(input)) throw actionError("pick one of the listed badges");
      if (input && input !== "none" && !badgeSettingsFor(socket.userEmail).unlocked[input]) throw actionError("you don't have that badge yet");
      setBadgeDisplay(socket.userEmail, input);
      forEachUserSocket(socket.userEmail, (s) => s.emit("badgeDisplayChanged", input));
      emitAllUserLists();
      emitAuthorProfile(socket.userEmail);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setColor", (input) => {
    try {
      applyNameColor(socket.userEmail, input);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  const ackHandler = (event, handler) => socket.on(event, async (payload, ack) => {
    if (typeof ack !== "function") return;
    try {
      if (!checkRateLimit(socket.userEmail, `account-${event}`, 30, 60_000)) throw Object.assign(new Error("slow down"), { expose: true });
      ack({ success: true, ...(await handler(payload && typeof payload === "object" ? payload : {})) });
    } catch (error) {
      if (!error.expose) console.error(`${event} failed:`, error);
      ack({ success: false, error: error.expose ? error.message : "something went wrong; try again" });
    }
  });
  const accountError = message => Object.assign(new Error(message), { expose: true });

  ackHandler("getMyBadges", () => ownBadgeState(socket.userEmail));
  ackHandler("pickBadge", ({ catalogId }) => pickOwnCatalogBadge(socket.userEmail, catalogId));
  ackHandler("removeMyBadge", ({ id }) => removeOwnCatalogBadge(socket.userEmail, id));
  ackHandler("setMyBadgeHidden", ({ id, hidden }) => setOwnBadgeHidden(socket.userEmail, id, hidden));
  ackHandler("setMyBadgeOrder", ({ ids }) => setOwnBadgeOrder(socket.userEmail, ids));
  ackHandler("getPrivacySettings", () => ({ settings: getUserSettings(socket.userEmail) }));
  ackHandler("setPrivacySettings", ({ dmPrivacy, showLastSeen, allowChannelInvites }) => {
    const current = getUserSettings(socket.userEmail);
    const next = {
      dmPrivacy: dmPrivacy === undefined ? current.dmPrivacy : dmPrivacy,
      showLastSeen: showLastSeen === undefined ? current.showLastSeen : showLastSeen,
      allowChannelInvites: allowChannelInvites === undefined ? current.allowChannelInvites : allowChannelInvites,
    };
    if (!["everyone", "verified", "nobody"].includes(next.dmPrivacy) || typeof next.showLastSeen !== "boolean"
      || typeof next.allowChannelInvites !== "boolean") {
      throw accountError("invalid privacy setting");
    }
    setUserSettings(socket.userEmail, next);
    return { settings: next };
  });

  ackHandler("setKeywords", ({ keywords }) => {
    if (!Array.isArray(keywords) || keywords.some((keyword) => typeof keyword !== "string")) throw accountError("invalid keywords");
    const unique = new Map(keywords.map((keyword) => keyword.replace(/\s+/g, " ").trim()).map((keyword) => [keyword.toLowerCase(), keyword]));
    const next = [...unique.values()];
    if (next.length > 20) throw accountError("you can have up to 20 keywords");
    if (next.some((keyword) => keyword.length < 2 || keyword.length > 40)) throw accountError("keywords need to be 2 to 40 characters");
    setKeywords(socket.userEmail, next);
    forEachUserSocket(socket.userEmail, (s) => {
      s.keywords = next;
      s.emit("keywords", next);
    });
    return {};
  });

  ackHandler("setPreferences", ({ preferences }) => {
    if (!preferences || typeof preferences !== "object") throw accountError("invalid settings");
    const next = { ...getPreferences(socket.userEmail) };
    for (const [key, isValid] of PREFERENCE_CHECKS) {
      if (!Object.hasOwn(preferences, key)) continue;
      const value = preferences[key];
      if (value === null) delete next[key];
      else if (typeof value === "string" && isValid(value)) next[key] = value;
    }
    setPreferences(socket.userEmail, next);
    forEachUserSocket(socket.userEmail, (s) => {
      if (s.id !== socket.id) s.emit("preferences", next);
    });
    return {};
  });

  ackHandler("getMessageContext", ({ messageId }) => {
    const target = typeof messageId === "string" ? getMessageById(messageId) : null;
    if (!target) {
      const context = typeof messageId === "string" ? privateChannels.contextFor(socket.userEmail, messageId) : null;
      if (!context) throw accountError("message not found");
      return context;
    }
    if (!channelExists(target.channel) || !channelMessageFor(target, socket.userEmail)) throw accountError("message not found");
    return {
      channel: target.channel,
      messages: getMessagesAround(messageId).map((message) => channelMessageFor(message, socket.userEmail)).filter(Boolean),
    };
  });
  ackHandler("getLatestMessages", () => ({ messages: channelHistoryFor(socket.currentChannel, socket.userEmail) }));

  const backgroundState = () => ({ settings: getBackgroundSettings(socket.userEmail) });
  const backgroundError = (fn) => {
    try {
      return fn();
    } catch (error) {
      throw accountError(error.message);
    }
  };
  const pushBackground = () => {
    const state = backgroundState();
    emitToUser(socket.userEmail, "backgroundSettings", state.settings);
    return state;
  };
  ackHandler("getBackgroundSettings", () => backgroundState());
  ackHandler("setBackground", ({ background }) => {
    setBackground(socket.userEmail, backgroundError(() => validateBackground(background, backgroundPresetIds)));
    return pushBackground();
  });
  ackHandler("setBackgroundStrength", ({ strength }) => {
    setBackgroundStrength(socket.userEmail, backgroundError(() => validateBackgroundStrength(strength)));
    return pushBackground();
  });
  ackHandler("saveCustomBackground", ({ id, colors, direction }) => {
    const custom = backgroundError(() => validateCustomBackground({ colors, direction }));
    const saved = getBackgroundSettings(socket.userEmail).saved;
    if (id !== undefined) {
      const index = saved.findIndex((entry) => entry.id === id);
      if (index === -1) throw accountError("that background no longer exists");
      saved[index] = { id, ...custom };
    } else {
      if (saved.length >= 10) throw accountError("you can save up to 10 backgrounds");
      saved.push({ id: randomBytes(6).toString("hex"), ...custom });
    }
    setSavedBackgrounds(socket.userEmail, saved);
    return { ...pushBackground(), id: id ?? saved[saved.length - 1].id };
  });
  ackHandler("deleteCustomBackground", ({ id }) => {
    const saved = getBackgroundSettings(socket.userEmail).saved;
    setSavedBackgrounds(socket.userEmail, saved.filter((entry) => entry.id !== id));
    return pushBackground();
  });

  const mcpUrl = () => process.env.MCP_RESOURCE_URL ||
    `${socket.handshake.headers["x-forwarded-proto"] || "http"}://${socket.handshake.headers.host}/mcp`;
  const mcpState = () => ({
    enabled: getUserSettings(socket.userEmail).mcpEnabled,
    url: mcpUrl(),
    apps: listMcpConnections(socket.userEmail),
  });
  ackHandler("getMcpSettings", () => mcpState());
  ackHandler("setMcpEnabled", ({ enabled }) => {
    if (typeof enabled !== "boolean") throw accountError("invalid setting");
    setUserSettings(socket.userEmail, { mcpEnabled: enabled });
    return mcpState();
  });
  ackHandler("setMcpAppRevoked", ({ clientId, revoked }) => {
    if (typeof clientId !== "string" || typeof revoked !== "boolean") throw accountError("invalid request");
    if (!setMcpConnectionRevoked(socket.userEmail, clientId, revoked)) throw accountError("app not found");
    return mcpState();
  });

  ackHandler("listMySessions", async () => {
    if (!socket.clerkId) return { sessions: [] };
    const sessions = await getActiveClerkSessions(socket.clerkId);
    return {
      sessions: sessions.map(s => ({
        id: s.id,
        current: s.id === socket.clerkSessionId,
        lastActiveAt: s.lastActiveAt,
        createdAt: s.createdAt,
        browser: [s.latestActivity?.browserName, s.latestActivity?.browserVersion].filter(Boolean).join(" ") || null,
        device: s.latestActivity?.deviceType || null,
        mobile: !!s.latestActivity?.isMobile,
        location: [s.latestActivity?.city, s.latestActivity?.country].filter(Boolean).join(", ") || null,
      })).sort((a, b) => Number(b.current) - Number(a.current) || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0)),
    };
  });

  async function revokeOwnSession(sessionId) {
    await clerk.sessions.revokeSession(sessionId);
    clerkSessionCache.set(sessionId, { active: false, checkedAt: Date.now() });
    db.prepare("DELETE FROM sessions WHERE clerk_session_id = ?").run(sessionId);
    for (const [, s] of io.sockets.sockets) {
      if (s.clerkSessionId === sessionId) {
        s.emit("kicked", "you signed out of this device from another session");
        s.skipLeaveMessage = true;
        s.disconnect();
      }
    }
  }

  ackHandler("revokeMySession", async ({ sessionId }) => {
    if (typeof sessionId !== "string" || !socket.clerkId) throw accountError("session not found");
    if (sessionId === socket.clerkSessionId) throw accountError("use sign out to end this session");
    const session = await clerk.sessions.getSession(sessionId).catch(() => null);
    if (!session || session.userId !== socket.clerkId) throw accountError("session not found");
    await revokeOwnSession(sessionId);
    return {};
  });

  ackHandler("revokeOtherSessions", async () => {
    if (!socket.clerkId) return { revoked: 0 };
    const others = (await getActiveClerkSessions(socket.clerkId)).filter(s => s.id !== socket.clerkSessionId);
    for (const session of others) await revokeOwnSession(session.id);
    return { revoked: others.length };
  });

  socket.on("setPronouns", (pronouns) => {
    const p = String(pronouns ?? "").slice(0, 40);
    setProfilePronouns(socket.userEmail, p);
    refreshDmProfiles();
    announceProfileChange(socket.userEmail);
  });

  socket.on("getAdminUsers", async (request = {}) => {
    if (!["admin", "owner"].includes(socket.userRole ?? "user")) return;
    const appSessionId = socket.appSessionId;
    const appUser = getSession(appSessionId);
    if (!appUser || !["admin", "owner"].includes(getRole(appUser.email)) ||
        !(await adminSecurity.check(appSessionId, appUser)).allowed) {
      socket.emit("commandError", "two-factor authentication is required for admin access");
      return;
    }
    const filters = request && typeof request === "object" && !Array.isArray(request) ? request : {};
    let users;
    let partial = false;
    try {
      users = await buildAdminUserList();
    } catch (e) {
      console.error("failed to load admin user list:", e);
      users = adminModerationFlags(buildUserList(null, true));
      partial = true;
    }
    socket.emit("adminUserlist", { ...paginateAdminUsers(users, filters), partial });
    socket.emit('adminIdentity', { email: socket.userEmail, role: getRole(socket.userEmail) });
    socket.emit('uRole', getRole(socket.userEmail));
  });

  socket.on("getProfile", (reqUsername, at) => {
    if (!reqUsername || typeof reqUsername !== "string") {
      socket.emit("profileData", null);
      return;
    }
    try {
      const staff = ["mod", "admin", "owner"].includes(getRole(socket.userEmail));
      const email = staff && Number.isFinite(at) ? getEmailByHandleAt(reqUsername, at) : getEmailByHandle(reqUsername);
      if (!email) {
        socket.emit("profileData", null);
        return;
      }
      if (!canViewProfile(socket.userEmail, email, dmStore.hasBlock)) {
        if (dmStore.hasBlock(socket.userEmail, email)) {
          socket.emit("profileData", { username: getStoredUsername(email) || reqUsername, handle: getHandle(email),
            blockedByMe: true });
        } else {
          socket.emit("profileData", { username: getStoredUsername(email) || reqUsername, handle: getHandle(email), unavailable: true });
        }
        return;
      }
      const profile = getProfileData(email);
      const role = getRole(email)
      const invisible = isInvisible(email);
      const isOwnProfile = socket.userEmail === email;
      const isOnline = (isOwnProfile || !invisible) && [...io.sockets.sockets.values()].some(
        (s) => s.userEmail === email && s.username,
      );
      socket.emit("profileData", {
        username: getStoredUsername(email) || reqUsername,
        handle: getHandle(email),
        bio: profile.bio ?? "",
        status: invisible && !isOwnProfile ? "offline" : profile.status ?? "",
        pronouns: profile.pronouns ?? "",
        color: getColor(email),
        avatar: getAvatar(email),
        avatarRing: profile.avatarRing,
        role,
        ...shownBadges(email, { owner: role === "owner", verified: isVerified(email), redVerified: isRedVerified(email) }),
        online: isOnline,
        lastSeen: isOnline || invisible || (!isOwnProfile && !getUserSettings(email).showLastSeen) ? null : (profile.lastSeen ?? null),
        banner: profile.bannerUrl ? { url: profile.bannerUrl, focusX: profile.bannerFocusX, focusY: profile.bannerFocusY } : null,
        theme: profile.themePreset || profile.themeTop ? { top: profile.themeTop, bottom: profile.themeBottom, preset: profile.themePreset } : null,
        customStatus: customStatusFor(email, { includeHidden: isOwnProfile }),
        profileBadges: publicProfileBadges(email),
      });
    } catch (e) {
      console.error("getProfile error:", e);
      socket.emit("profileData", null);
    }
  });

  // Profile pictures live in Clerk. The client uploads or removes the image
  // via clerk-js, then asks us to re-sync. We read the authoritative image URL
  // straight from Clerk (never trusting a client-supplied URL) so a user can't
  // spoof someone else's picture.
  socket.on("refreshAvatar", async () => {
    try {
      // sessions minted before we stored the Clerk id fall back to an email
      // lookup (then cache it so subsequent refreshes are cheap)
      if (!socket.clerkId) {
        const list = await clerk.users.getUserList({
          emailAddress: [socket.userEmail],
          limit: 1,
        });
        socket.clerkId = list.data?.[0]?.id ?? null;
      }
      if (!socket.clerkId) return;
      const u = await clerk.users.getUser(socket.clerkId);
      const url = u.hasImage ? u.imageUrl : null;
      if (url) setAvatar(socket.userEmail, url);
      else deleteAvatar(socket.userEmail);
      socket.cachedAvatar = url;
      socket.emit("savedAvatar", url);
      refreshDmProfiles();
      emitAuthorProfile(socket.userEmail);
      emitUserList(socket.currentChannel);
    } catch (e) {
      console.error("refreshAvatar failed:", e);
    }
  });

  socket.on("setUsername", (name) => {
    if (!isValidUsername(name)) {
      if (name === 'pending') {
        socket.emit('commandError', 'you cannot set your username to "pending"', 'error')
      } else {
        socket.emit(
          "commandError",
          "invalid display name, make sure it's within the character limit and uses only letters and numbers",
          'error',
        );
      }
      return;
    }
    const prevUser = socket.username;
    socket.username = name;
    if (prevUser !== name) emitOnlineUserCount();
    saveUsername(socket.userEmail, name);
    if (!socket.handle) {
      const record = getHandleRecord(socket.userEmail) ?? { handle: ensureHandle(socket.userEmail, name), confirmed: 0 };
      socket.handle = record.handle;
      socket.handleConfirmed = !!record.confirmed;
      socket.emit("savedHandle", { handle: socket.handle, confirmed: socket.handleConfirmed });
    }
    refreshDmProfiles();
    if (prevUser && prevUser !== name) {
      socket.broadcast.emit("userRenamedSys", { from: prevUser, to: name });
      socket.emit("userRenamed", { from: prevUser, to: name });
      emitAuthorProfile(socket.userEmail);
    }
    emitAllUserLists();
  });

  socket.on("setHandle", async (input) => {
    try {
      await setHandleAs(socket.userEmail, input);
    } catch (e) {
      socket.emit("commandError", e.expose ? e.message : "could not change your username", "error");
      if (e.statusCode === 409) socket.emit("handleTaken", normalizeHandle(input));
    }
  });

  socket.on("typing", () => {
    if (!socket.username || socket.currentDm || isInvisible(socket.userEmail)) return;
    for (const recipient of io.sockets.sockets.values()) {
      if (recipient !== socket && recipient.currentChannel === socket.currentChannel &&
          !dmStore.hasBlock(recipient.userEmail, socket.userEmail)) recipient.emit("typing", socket.username);
    }
  });

  socket.on("stopTyping", () => {
    if (socket.currentDm) return;
    socket
      .to(roomOf(socket.currentChannel))
      .emit("stopTyping", socket.username);
  });

  socket.on("userActive", () => {
    if (socket.username && !socket.hasJoined) {
      socket.hasJoined = true;
    }
  });

  socket.on("disconnect", () => {
    refreshDmProfiles();
    emitOnlineUserCount();
    emitUserList(socket.currentChannel);
  });

  socket.on("deleteMessage", (messageId) => {
    if (socket.currentDm || !socket.currentChannel) return;
    const msg = typeof messageId === "string" ? getMessageById(messageId) : null;
    if (!msg || msg.channel !== socket.currentChannel) {
      if (["mod", "admin", "owner"].includes(socket.userRole)) {
        recordStaffAction(socket, "deletemessage", {
          target: "message",
          outcome: "failed",
          details: { channel: socket.currentChannel, failure: "message not found" },
        });
      }
      return;
    }

    const isOwnerOfMsg = msg.ownerEmail === socket.userEmail;
    const isAdmin = ['mod', 'admin', 'owner'].includes(socket.userRole);

    if (!isOwnerOfMsg && !isAdmin) {
      recordStaffAction(socket, "deletemessage", {
        target: msg.ownerEmail || null,
        outcome: "denied",
        details: { channel: socket.currentChannel },
      });
      socket.emit("commandError", "you can only delete your own messages", 'error');
      return;
    }
    deleteMessage(messageId);
    if (!isOwnerOfMsg) {
      recordStaffAction(socket, "deletemessage", {
        target: msg.ownerEmail || null,
        details: { channel: socket.currentChannel, messageId },
      });
    }
    io.to(roomOf(socket.currentChannel)).emit("messageDeleted", messageId);
  });

  socket.on("editMessage", (payload) => {
    if (socket.currentDm || !socket.currentChannel || !payload || typeof payload !== "object") return;
    try {
      editChannelMessageAs(socket.userEmail, payload.messageId, payload.text, { channel: socket.currentChannel });
    } catch (error) {
      if (!error.expose) console.error("edit message failed:", error);
      socket.emit("commandError", error.expose ? error.message : "couldn't edit that message", "error");
    }
  });

  socket.on("setPinned", (payload) => {
    if (socket.currentDm || !socket.currentChannel || !payload || typeof payload !== "object") return;
    const command = payload.pinned ? "pinmessage" : "unpinmessage";
    try {
      const message = setMessagePinnedAs(socket.userEmail, payload.messageId, !!payload.pinned, { channel: socket.currentChannel });
      recordStaffAction(socket, command, {
        target: message.ownerEmail || null,
        details: { channel: message.channel, messageId: message.id },
      });
    } catch (error) {
      if (!error.expose) console.error("pin message failed:", error);
      if (error.statusCode === 403) {
        recordStaffAction(socket, command, { target: "message", outcome: "denied", details: { channel: socket.currentChannel } });
      }
      socket.emit("commandError", error.expose ? error.message : "couldn't update pins", "error");
    }
  });

  socket.on("searchMessages", (payload, ack) => {
    if (typeof ack !== "function") return;
    if (!payload || typeof payload !== "object" || typeof payload.query !== "string") return ack({ error: "invalid search" });
    const query = payload.query.trim();
    if (query.length < 2 || query.length > 100) return ack({ error: "search for 2 to 100 characters" });
    const channel = typeof payload.channel === "string" ? payload.channel : null;
    if (channel && !channelExists(channel)) return ack({ error: "channel not found" });
    if (!checkRateLimit(socket.userEmail, "search", 40, 60_000)) return ack({ error: "you're searching too fast, slow down" });
    const results = searchMessages(query, { channel, limit: 30, viewerEmail: socket.userEmail })
      .map((row) => getMessageById(row.id))
      .filter(Boolean)
      .map((message) => channelMessageFor(message, socket.userEmail))
      .filter(Boolean)
      .map(({ reactions, replyTo, mentions, ...message }) => message);
    ack({ query, results });
  });

  socket.on("getPins", () => {
    if (socket.currentDm || !socket.currentChannel) return;
    const channel = socket.currentChannel;
    socket.emit("pins", {
      channel,
      messages: getPinnedMessages(channel).map((message) => channelMessageFor(message, socket.userEmail)).filter(Boolean),
    });
  });

  socket.on("createPoll", async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (!payload || typeof payload !== "object") return reply({ error: "couldn't create that poll" });
    try {
      await createPollAs(socket, payload);
      reply({ ok: true });
    } catch (error) {
      if (!error.expose) console.error("create poll failed:", error);
      reply({ error: error.expose ? error.message : "couldn't create that poll" });
    }
  });

  socket.on("votePoll", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (!payload || typeof payload !== "object") return reply({ error: "poll not found" });
    try {
      votePollAs(socket, payload);
      reply({ ok: true });
    } catch (error) {
      if (!error.expose) console.error("vote poll failed:", error);
      reply({ error: error.expose ? error.message : "couldn't save your vote" });
    }
  });

  socket.on("endPoll", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (!payload || typeof payload !== "object") return reply({ error: "poll not found" });
    try {
      endPollAs(socket, payload);
      reply({ ok: true });
    } catch (error) {
      if (!error.expose) console.error("end poll failed:", error);
      reply({ error: error.expose ? error.message : "couldn't end that poll" });
    }
  });

  socket.on("toggleReaction", (payload) => {
    if (socket.currentDm || !socket.currentChannel || !payload || typeof payload !== "object") return;
    try {
      reactToMessage(socket.userEmail, socket.userRole, {
        messageId: payload.messageId,
        emoji: payload.emoji,
        channel: socket.currentChannel,
      });
    } catch (error) {
      if (error.statusCode === 404) return;
      socket.emit("commandError", error.message, /different reactions/.test(error.message) ? "info" : "error");
    }
  });

  socket.on("switchChannel", (name) => {
    if (typeof name !== "string" || !channelExists(name)) return;
    const prev = socket.currentChannel;
    if (prev === name && !socket.currentDm && !socket.currentPrivate) return;
    directMessages.stopTyping(socket);
    privateChannels.clearCurrent(socket);
    socket.currentDm = null;
    if (prev) {
      socket.to(roomOf(prev)).emit("stopTyping", socket.username);
      socket.leave(roomOf(prev));
    }
    socket.join(roomOf(name));
    socket.currentChannel = name;
    socket.emit(
      "history",
      channelHistoryFor(name, socket.userEmail),
    );
    socket.emit("switchedChannel", name);
    emitUserList();
  });

  socket.on("setChannelTopic", (payload) => {
    if (!payload || typeof payload !== "object") return;
    const channel = typeof payload.channel === "string" ? payload.channel : "";
    if (!PIN_ROLES.includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "channeltopic", { target: channel.slice(0, 80) || null, outcome: "denied" });
      socket.emit("commandError", "only moderators can change the channel topic", "error");
      return;
    }
    if (!channelExists(channel)) return socket.emit("commandError", "channel not found", "error");
    if (typeof payload.topic !== "string" && payload.topic !== null) return;
    const topic = (payload.topic ?? "").replace(/\s+/g, " ").trim();
    if (topic.length > MAX_TOPIC_LENGTH) {
      return socket.emit("commandError", `topics can be up to ${MAX_TOPIC_LENGTH} characters`, "error");
    }
    if (!checkRateLimit(socket.userEmail, "channel-topic", 10, 60_000)) {
      return socket.emit("commandError", "you're changing topics too fast, slow down", "error");
    }
    const previous = listChannels().find((c) => c.name === channel)?.topic ?? null;
    setChannelTopic(channel, topic || null);
    recordStaffAction(socket, "channeltopic", { target: channel, details: { previousTopic: previous, topic: topic || null } });
    io.emit("channelTopics", channelTopics());
  });

  socket.on("createChannel", (rawName) => {
    if (!['owner'].includes(socket.userRole)) {
      recordStaffAction(socket, "createchannel", { target: String(rawName ?? "").slice(0, 80), outcome: "denied" });
      return;
    }
    const name = String(rawName ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-");
    if (!/^[a-z0-9-]{1,24}$/.test(name)) {
      recordStaffAction(socket, "createchannel", { target: name || null, outcome: "failed", details: { failure: "invalid channel name" } });
      return socket.emit(
        "commandError",
        "invalid channel name (use a-z, 0-9, - ; max 24)",
        'error'
      );
    }
    if (channelExists(name)) {
      recordStaffAction(socket, "createchannel", { target: name, outcome: "failed", details: { failure: "channel already exists" } });
      return socket.emit("commandError", "channel already exists", 'error');
    }
    createChannel(name, socket.userEmail);
    recordStaffAction(socket, "createchannel", { target: name });
    io.emit(
      "channels",
      listChannels().map((c) => c.name),
    );
  });

  socket.on("deleteChannel", (rawName) => {
    if (!["owner"].includes(socket.userRole)) {
      recordStaffAction(socket, "deletechannel", { target: String(rawName ?? "").slice(0, 80), outcome: "denied" });
      return;
    }
    const name = String(rawName ?? "")
      .trim()
      .toLowerCase();
    if (name === "main") {
      recordStaffAction(socket, "deletechannel", { target: name, outcome: "failed", details: { failure: "the main channel cannot be deleted" } });
      return socket.emit("commandError", "the main channel cannot be deleted", 'error');
    }
    if (!channelExists(name)) {
      recordStaffAction(socket, "deletechannel", { target: name || null, outcome: "failed", details: { failure: "channel not found" } });
      return;
    }
    const messagesRemoved = db.prepare("SELECT COUNT(*) AS count FROM messages WHERE channel = ?").get(name).count;
    deleteChannel(name);
    recordStaffAction(socket, "deletechannel", { target: name, details: { messagesRemoved } });
    // move anyone viewing the deleted channel back to main
    for (const [, s] of io.sockets.sockets) {
      if (s.currentChannel !== name) continue;
      privateChannels.clearCurrent(s);
      s.leave(roomOf(name));
      s.join(roomOf("main"));
      s.currentChannel = "main";
      s.emit(
        "history",
        channelHistoryFor("main", s.userEmail),
      );
      s.emit("switchedChannel", "main");
    }
    io.emit(
      "channels",
      listChannels().map((c) => c.name),
    );
    emitUserList("main");
  });

  socket.on("renameChannel", (payload) => {
    const from = typeof payload?.from === "string" ? payload.from : "";
    if (getRole(socket.userEmail) !== "owner") {
      recordStaffAction(socket, "renamechannel", { target: from.slice(0, 80) || null, outcome: "denied" });
      return socket.emit("commandError", "only the owner can rename channels", "error");
    }
    const to = String(payload?.to ?? "").trim().toLowerCase().replace(/\s+/g, "-");
    const fail = (failure) => {
      recordStaffAction(socket, "renamechannel", { target: from.slice(0, 80) || null, outcome: "failed", details: { failure, to: to.slice(0, 80) } });
      socket.emit("commandError", failure, "error");
    };
    if (from === "main") return fail("the main channel cannot be renamed");
    if (!channelExists(from)) return fail("channel not found");
    if (!/^[a-z0-9-]{1,24}$/.test(to)) return fail("invalid channel name (use a-z, 0-9, - ; max 24)");
    if (to === from) return;
    if (channelExists(to)) return fail("a channel with that name already exists");
    renameChannel(from, to);
    for (const s of io.sockets.sockets.values()) {
      if (s.currentChannel !== from) continue;
      s.leave(roomOf(from));
      s.join(roomOf(to));
      s.currentChannel = to;
    }
    recordStaffAction(socket, "renamechannel", { target: to, details: { from, to } });
    io.emit("channelRenamed", { from, to });
    io.emit("channels", listChannels().map((c) => c.name));
    io.emit("channelTopics", channelTopics());
    io.emit("channelSettings", channelSettings());
  });

  socket.on("setChannelPosting", (payload) => {
    const channel = typeof payload?.channel === "string" ? payload.channel : "";
    if (!["admin", "owner"].includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "channelposting", { target: channel.slice(0, 80) || null, outcome: "denied" });
      return socket.emit("commandError", "only admins can change who can post", "error");
    }
    if (!channelExists(channel)) return socket.emit("commandError", "channel not found", "error");
    const posting = payload.posting === "staff" || payload.posting === "everyone" ? payload.posting : null;
    if (!posting) return;
    const previous = getChannelPosting(channel);
    if (previous === posting) return;
    setChannelPosting(channel, posting);
    recordStaffAction(socket, "channelposting", { target: channel, details: { previous, posting } });
    io.emit("channelSettings", channelSettings());
  });

  socket.on("setChannelSlowmode", (payload) => {
    const channel = typeof payload?.channel === "string" ? payload.channel : "";
    if (!["mod", "admin", "owner"].includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "channelslowmode", { target: channel.slice(0, 80) || null, outcome: "denied" });
      return socket.emit("commandError", "only mods can change slowmode", "error");
    }
    if (!channelExists(channel)) return socket.emit("commandError", "channel not found", "error");
    const seconds = SLOWMODE_VALUES.includes(payload.seconds) ? payload.seconds : null;
    if (seconds === null) return;
    const previous = getChannelSlowmode(channel);
    if (previous === seconds) return;
    setChannelSlowmode(channel, seconds);
    recordStaffAction(socket, "channelslowmode", { target: channel, details: { previous, seconds } });
    io.emit("channelSettings", channelSettings());
  });

  socket.on("message", async (data) => {
    if (socket.currentDm || !socket.currentChannel || !data || typeof data !== "object") return;
    const destination = socket.currentChannel;
    if (data.channel !== undefined && data.channel !== destination) {
      socket.emit("commandError", "channel changed; please resend your message", "error");
      return;
    }
    // check if muted
    if (
      isMuted(socket.userEmail) &&
      socket.userRole !== "owner"
    ) {
      const m = getMute(socket.userEmail);
      socket.emit(
        "commandError",
        `you are muted${m.until ? " until " + new Date(m.until).toLocaleString() : ""} - reason: ${m.reason}`,
        'error',
      );
      return;
    }

    try {
      validateMessageContent(data.text ?? "", data.image);
      consumeMessageCooldown(socket.userEmail);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
      return;
    }

    if (chatMuted && !["mod", "admin", "owner"].includes(socket.userRole)) {
      socket.emit("showE", "chat is currently muted");
      return;
    }

    const raw = data.text ?? "";
    if (raw.startsWith("/")) {
      const sp = raw.indexOf(" ");
      const name = sp === -1 ? raw : raw.slice(0, sp);
      const rest = sp === -1 ? "" : raw.slice(sp + 1).trim();
      const cmd = commands[name];
      // todo: improve this, preferrably make it fetch some kind of admin flag/metadata from clerk account
      if (cmd) {
        const roleValues = { user: 0, mod: 1, admin: 2, owner: 3 };
        if (cmd.minRole && (roleValues[socket.userRole] ?? 0) < roleValues[cmd.minRole]) {
          const auditName = name.slice(1);
          recordStaffAction(socket, auditName, {
            target: staffCommandTarget(auditName, rest),
            outcome: "denied",
          });
          socket.emit('commandError', "you don't have permission to use this command", 'error');
          return;
        }
        await cmd.run(socket, rest, data);
        return;
      }
    }

    const channelBlocked = channelPostingError(destination, getRole(socket.userEmail));
    if (channelBlocked) {
      socket.emit("commandError", channelBlocked, "error");
      return;
    }

    try {
      checkSlowmode(socket.userEmail, destination);
    } catch (error) {
      socket.emit("slowmodeWait", error.retryAfter);
      socket.emit("commandError", error.message, "error");
      return;
    }

    markSlowmode(socket.userEmail, destination);
    await deliverChannelMessage(
      { email: socket.userEmail, username: socket.username, role: socket.userRole },
      data,
      destination,
    );
  });
});

for (const { messageId, endsAt } of listOpenPolls()) {
  if (endsAt <= Date.now()) endPoll(messageId, Date.now());
  else schedulePollEnd(messageId, endsAt);
}

const HTTP_ACTIONS = {
  "/admin/announcement": { action: "announcement.update", category: "settings", target: "site announcement", detailFields: ["type", "color", "hideable"] },
  "/admin/emoji/add": { action: "emoji.add", category: "emoji", targetField: "shortcode", detailFields: ["shortcode"] },
  "/admin/emoji/replace": { action: "emoji.replace", category: "emoji", targetField: "shortcode", detailFields: ["shortcode"] },
  "/admin/emoji/delete": { action: "emoji.delete", category: "emoji", targetField: "shortcode", detailFields: ["shortcode"] },
  "/admin/stats-visibility": {
    action: payload => typeof payload.disabled === "boolean"
      ? payload.disabled ? "stats.disable" : "stats.enable"
      : "stats.change",
    category: "settings", target: "stats", detailFields: ["disabled"],
  },
  "/admin/mutechat": {
    action: payload => typeof payload.muted === "boolean"
      ? payload.muted ? "chat.mute" : "chat.unmute"
      : "chat.mute_change",
    category: "settings", target: "chat", detailFields: ["muted"],
  },
  "/admin/maintenance": {
    action: payload => typeof payload.reason === "string"
      ? !payload.reason ? "maintenance.disable" : payload.edit === true ? "maintenance.edit" : "maintenance.enable"
      : "maintenance.change",
    category: "settings", target: "maintenance", detailFields: ["reason", "minutes"],
  },
  "/admin/emoji/sync": { action: "emoji.reload", category: "emoji", target: "emoji storage" },
  "/admin/clear": { action: "channel.clear", category: "content", targetField: "channel", detailFields: ["channel"] },
  "/admin/verify": { action: "user.verify", category: "verification", targetField: "email" },
  "/admin/unverify": { action: "user.unverify", category: "verification", targetField: "email" },
  "/admin/redverify": { action: "user.red_verify", category: "verification", targetField: "email" },
  "/admin/unredverify": { action: "user.red_unverify", category: "verification", targetField: "email" },
  "/admin/hide": { action: "user.hide", category: "moderation", targetField: "email" },
  "/admin/unhide": { action: "user.unhide", category: "moderation", targetField: "email" },
  "/admin/user/color": { action: "user.set_color", category: "moderation", targetField: "email", detailFields: ["color"] },
  "/admin/user/ban": { action: "user.ban", category: "moderation", targetField: "email", detailFields: ["reason"] },
  "/admin/user/unban": { action: "user.unban", category: "moderation", targetField: "email" },
  "/admin/user/kick": { action: "user.kick", category: "moderation", targetField: "email", detailFields: ["reason"] },
  "/admin/user/mute": { action: "user.mute", category: "moderation", targetField: "email", detailFields: ["reason", "duration"] },
  "/admin/user/unmute": { action: "user.unmute", category: "moderation", targetField: "email" },
  "/admin/user/badge/add": { action: "user.badge_add", category: "accounts", targetField: "email", detailFields: ["label", "emoji"] },
  "/admin/user/badge/remove": { action: "user.badge_remove", category: "accounts", targetField: "email" },
  "/admin/badges/catalog/add": { action: "badge_catalog.add", category: "customization", targetField: "label", detailFields: ["label", "emoji", "color"] },
  "/admin/badges/catalog/update": { action: "badge_catalog.update", category: "customization", targetField: "label", detailFields: ["label", "emoji", "color"] },
  "/admin/badges/catalog/delete": { action: "badge_catalog.delete", category: "customization" },
  "/admin/user/custom-status/clear": { action: "user.custom_status_clear", category: "accounts", targetField: "email" },
  "/admin/user/role": { action: "user.role_change", category: "accounts", targetField: "email", detailFields: ["role"] },
  "/admin/user/revoke-session": { action: "user.session_revoke", category: "accounts", target: "account session", targetField: "email" },
  "/admin/user/revoke-all-sessions": { action: "user.sessions_revoke_all", category: "accounts", targetField: "email" },
  "/admin/user/ban-clerk": { action: "user.clerk_ban", category: "accounts", targetField: "email" },
};

function parseActionResponse(responseBody) {
  try {
    const body = Buffer.isBuffer(responseBody) ? responseBody.toString("utf8") : responseBody;
    return typeof body === "string" ? JSON.parse(body) : null;
  } catch {
    return null;
  }
}

function actionDetailsFromRequest(definition, payload, req, statusCode, response) {
  const details = { source: "admin API", ...(req.actionAuditDetails || {}) };
  for (const field of definition.detailFields || []) {
    const value = payload?.[field];
    if (typeof value === "string" && value.trim()) details[field] = value.trim().slice(0, 1000);
    else if (typeof value === "number" && Number.isFinite(value)) details[field] = value;
    else if (typeof value === "boolean") details[field] = value;
  }
  if (typeof statusCode === "number" && (statusCode < 200 || statusCode >= 300)) {
    details.httpStatus = statusCode;
  }
  if (typeof response?.error === "string") {
    details.failure = response.error.slice(0, 300);
  } else if (response?.kicked === false) {
    details.failure = "target was not online";
  }
  return details;
}

function attachActionAudit(req, res, url) {
  if (req.method !== "POST") return;
  const definition = HTTP_ACTIONS[url.pathname];
  if (!definition) return;

  // Keep only a small, short-lived request buffer so JSON action fields can be
  // extracted without ever persisting session tokens or arbitrary request data.
  let requestBody = "";
  let bodyTooLarge = false;
  req.on("data", chunk => {
    if (bodyTooLarge) return;
    if (Buffer.byteLength(requestBody) + chunk.length > 16 * 1024) {
      requestBody = "";
      bodyTooLarge = true;
      return;
    }
    requestBody += chunk.toString("utf8");
  });

  const originalEnd = res.end;
  let recorded = false;
  res.end = function (...args) {
    if (!recorded) {
      recorded = true;
      try {
        let payload = req.actionAuditPayload || {};
        if (!bodyTooLarge && !req.actionAuditPayload) {
          try { payload = JSON.parse(requestBody || "{}"); } catch {}
        }
        let actorSession = null;
        try { actorSession = getRequestUser(req); } catch {}
        if (actorSession) {
          const role = getRole(actorSession.email);
          const statusCode = res.statusCode || 200;
          const response = parseActionResponse(args[0]);
          const completed = statusCode >= 200 && statusCode < 300 && response?.success !== false && response?.kicked !== false && typeof response?.error !== "string";
          const outcome = completed
            ? "success"
            : [401, 403].includes(statusCode) ? "denied" : "failed";
          let action = typeof definition.action === "function"
            ? definition.action(payload)
            : definition.action;
          let target = req.actionAuditTarget || definition.target || payload?.[definition.targetField] || null;
          if (url.pathname === "/admin/user/revoke-session") {
            const targetSession = payload?.sessionId;
            if (typeof targetSession === "string") {
              target = db.prepare("SELECT email FROM sessions WHERE clerk_session_id = ? LIMIT 1").get(targetSession)?.email || "account session";
            }
          }
          addActionLog({
            actorEmail: actorSession.email,
            actorUsername: getStoredUsername(actorSession.email),
            actorRole: role,
            action,
            category: definition.category,
            target,
            outcome,
            details: actionDetailsFromRequest(definition, payload, req, statusCode, response),
          });
        }
      } catch (error) {
        console.error("failed to record admin action:", error);
      }
    }
    return originalEnd.apply(this, args);
  };
}

httpServer.on("request", async (req, res) => {
  if (res.headersSent || req.url.startsWith("/socket.io/")) return;
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline' https://clerk.chattm.app https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net data:; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https: wss: ws:; frame-src https:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if ((req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  const url = new URL(
    req.url,
    `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`,
  );
  attachActionAudit(req, res, url);
  if (mcpService.handles(url) && await mcpService.handleHttp(req, res, url)) return;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && parseCookies(req).session && !isSameOriginRequest(req)) {
    sendJson(res, 403, { error: "same-origin request required" });
    return;
  }
  // Run before any admin handler, including private report downloads.
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/") || (url.pathname === "/stats" && url.searchParams.get("refresh") === "1")) {
    const sessionId = parseCookies(req).session;
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    const reply = (status, data) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(data));
    };
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      reply(403, { error: "forbidden" });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD" && !isSameOriginRequest(req)) {
      reply(403, { error: "same-origin request required" });
      return;
    }
    req.pause();
    const security = await adminSecurity.check(sessionId, user);
    req.resume();
    if (url.pathname === "/admin/security/status" && req.method === "GET") {
      reply(security.error === "unavailable" ? 503 : 200, security);
      return;
    }
    if (!security.allowed) {
      const pages = ["/admin", "/admin/users", "/admin/emoji", "/admin/customization", "/admin/logs", "/admin/reports"];
      if (req.method === "GET" && pages.includes(url.pathname)) {
        const html = await renderPage("admin-security.html", {
          ADMIN_NAV_LINKS: renderAdminNav(role, url.pathname),
          PAGE_TITLE: escapeHtml(({ "/admin": "overview", "/admin/users": "users", "/admin/emoji": "emoji", "/admin/customization": "customization", "/admin/logs": "logs", "/admin/reports": "reports" })[url.pathname]),
          WARNING: security.error === "setup_required"
            ? "two-factor authentication is required to access the admin panel. enable it on your Clerk account before returning."
            : "we couldn't confirm your account security. admin access is unavailable. please sign in again or try later.",
        });
        res.writeHead(403, { "content-type": "text/html", "cache-control": "no-store" });
        res.end(html);
      } else reply(403, { error: "admin_2fa_required" });
      return;
    }
    res.setHeader("cache-control", "no-store");
  }

  const privateFileRoute = url.pathname === "/dm/upload" || url.pathname.startsWith("/dm/files/") ||
    /^\/admin\/reports\/\d+\/files\//.test(url.pathname);
  if (privateFileRoute && await directMessages.handleHttp(req, res, url)) return;

  if (req.method === "HEAD") req.method = "GET";

  // Clerk sign-in: the client signs in with clerk-js and POSTs the resulting
  // session JWT here. We verify it, resolve the user's primary email, and mint
  // one of our own SQLite sessions (same shape the app already expects).
  if (url.pathname === "/clerk-login" && req.method === "POST") {
    const ip = getClientIp(req);
    if (!checkRateLimit(ip, "clerk-login", 30, 60 * 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "too many attempts, try again later" }));
      return;
    }
    let body = "";
    req.on("data", (d) => {
      body += d;
    });
    req.on("end", async () => {
      const fail = (code, error) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify({ error }));
      };
      try {
        const token = JSON.parse(body).token;
        if (!token) return fail(400, "missing token");

        // Verify the session JWT against Clerk's JWKS using our secret key.
        // We intentionally do NOT pass authorizedParties here: native (mobile)
        // session tokens have no `azp` claim, and @clerk/backend rejects a
        // missing azp when authorizedParties is set. We re-apply the CSRF
        // check ourselves below, but only for tokens that actually carry an
        // azp (i.e. browser origins) so native clients can still sign in.
        const claims = await verifyToken(token, {
          secretKey: process.env.CLERK_SECRET_KEY,
        });
        if (
          claims.azp &&
          clerkAuthorizedParties.length &&
          !clerkAuthorizedParties.includes(claims.azp)
        ) {
          return fail(401, "unauthorized origin");
        }

        // session tokens don't carry the email, so look the user up
        const user = await clerk.users.getUser(claims.sub);
        const primaryEmail = user.emailAddresses.find(
          (e) => e.id === user.primaryEmailAddressId,
        )?.emailAddress;
        if (!primaryEmail) return fail(400, "no email on Clerk account");

        const email = normalizeEmail(primaryEmail);
        const role = user.publicMetadata?.role ?? "user"
        setRole(email, role)
        if (user.username) syncClerkHandle(email, user.username)
        dropRedColorIfIneligible(email)

        // Clerk is the source of truth for profile pictures. Reconcile the
        // in-app avatar with the user's Clerk image on every sign-in.
        let clerkUser = user;
        try {
          const existingAvatar = getAvatar(email);
          const s3base = process.env.AWS_S3_PUBLIC_URL;
          // one-time migration: the user set a custom (S3) avatar before we
          // moved to Clerk and has no Clerk image yet → push it up to Clerk
          // once. Users with only the default avatar are never synced.
          if (
            !clerkUser.hasImage &&
            existingAvatar &&
            s3base &&
            existingAvatar.startsWith(`${s3base}/avatars/`)
          ) {
            const imgRes = await fetch(existingAvatar);
            if (imgRes.ok) {
              // Clerk uses the blob's content-type as the upload image type and
              // rejects anything non-image (S3 can hand back text/plain or an
              // empty type). Force a real image type from the file extension.
              const ext = new URL(existingAvatar).pathname
                .split(".")
                .pop()
                .toLowerCase();
              const mime =
                {
                  jpg: "image/jpeg",
                  jpeg: "image/jpeg",
                  png: "image/png",
                  gif: "image/gif",
                  webp: "image/webp",
                }[ext] || "image/jpeg";
              const bytes = await imgRes.arrayBuffer();
              const blob = new Blob([bytes], { type: mime });
              await clerk.users.updateUserProfileImage(clerkUser.id, {
                file: blob,
              });
              clerkUser = await clerk.users.getUser(clerkUser.id);
            }
          }
          // Clerk image → in-app avatar. If migration failed we keep the
          // existing avatar rather than dropping the user's picture.
          if (clerkUser.hasImage && getAvatar(email) !== clerkUser.imageUrl) {
            setAvatar(email, clerkUser.imageUrl);
            emitAuthorProfile(email);
          }
        } catch (e) {
          console.error("clerk avatar sync failed:", e);
        }

        await appendFile(
          "login.log",
          `${new Date().toISOString()}: ${email} signed in from ${ip}\n`,
        );
        const sessionid = randomBytes(32).toString("hex");
        saveSession(sessionid, {
          email,
          ip,
          clerkId: clerkUser.id,
          clerkSessionId: claims.sid ?? null,
          role,
        });
        res.writeHead(200, {
          "content-type": "application/json",
          "Set-Cookie": sessionCookie(sessionid, req),
        });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        console.error("clerk-login failed:", e);
        fail(401, "invalid or expired sign-in");
      }
    });
    return;
  }

  if (url.pathname === "/me") {
    const s = getRequestUser(req);
    if (!s) {
      res.writeHead(401);
      res.end("{}");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        username: getStoredUsername(s.email) ?? null,
      }),
    );
    return;
  }

  if (url.pathname === "/me/export" && req.method === "GET") {
    const user = getRequestUser(req);
    if (!user) {
      sendJson(res, 401, { error: "sign in with an account to download your data" });
      return;
    }
    if (!checkRateLimit(user.email, "data-export", 5, 60 * 60 * 1000)) {
      sendJson(res, 429, { error: "you can download your data 5 times an hour" });
      return;
    }
    const data = { ...exportUserData(user.email), ...privateChannels.exportFor(user.email) };
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="chattm-data-${new Date().toISOString().slice(0, 10)}.json"`,
    });
    res.end(JSON.stringify(data, null, 2));
    return;
  }

  if (url.pathname === "/me/delete" && req.method === "POST") {
    const user = getRequestUser(req);
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return;
    }
    if (!user) {
      sendJson(res, 401, { error: "sign in again to delete your account" });
      return;
    }
    const email = user.email;
    if (getRole(email) === "owner") {
      sendJson(res, 403, { error: "the owner account can't be deleted from settings" });
      return;
    }
    if (!checkRateLimit(email, "account-delete", 5, 60 * 60 * 1000)) {
      sendJson(res, 429, { error: "too many attempts; try again later" });
      return;
    }
    const currentName = getStoredUsername(email) || "";
    if (typeof payload.confirm !== "string" || payload.confirm.trim().toLowerCase() !== currentName.toLowerCase()) {
      sendJson(res, 400, { error: "type your username exactly to confirm" });
      return;
    }
    try {
      let clerkId = user.clerkId || db.prepare("SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1").get(email)?.clerk_id;
      if (!clerkId) clerkId = (await clerk.users.getUserList({ emailAddress: [email], limit: 1 })).data?.[0]?.id;
      if (clerkId) await clerk.users.deleteUser(clerkId);
    } catch (error) {
      console.error("account deletion: clerk delete failed:", error);
      sendJson(res, 502, { error: "couldn't delete your sign-in account; nothing was changed. try again." });
      return;
    }
    privateChannels.removeEverywhere(email);
    try {
      addActionLog({
        actorEmail: email,
        actorUsername: currentName,
        actorRole: getRole(email),
        action: "user.self_delete",
        category: "accounts",
        target: email,
        outcome: "success",
        details: { source: "settings" },
      });
    } catch (error) {
      console.error("failed to record account deletion:", error);
    }
    const bannerKey = getProfileData(email).bannerKey;
    deleteUserData(email);
    deleteBannerObject(bannerKey);
    forEachUserSocket(email, s => {
      s.emit("kicked", "your account was deleted");
      s.skipLeaveMessage = true;
      s.disconnect();
    });
    emitAllUserLists();
    refreshDmProfiles();
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "Set-Cookie": clearSessionCookie(),
    });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  if (url.pathname === "/signout") {
    const sessionId = parseCookies(req).session;
    if (sessionId) {
      deleteSession(sessionId);
    }
    // ?signedout=1 tells the login page to also end the Clerk session so the
    // user isn't silently re-signed-in on the next visit
    res.writeHead(302, {
      Location: "/?signedout=1",
      "Set-Cookie": clearSessionCookie(),
    });
    res.end();
    return;
  }

  if (url.pathname === "/upload") {
    const allowedOrigins = [
      "http://localhost:3000",
      "https://chattm.app",
      "https://beta.chattm.app",
    ];
    const origin = req.headers.origin;
    if (allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    }
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    const uploadIp = getClientIp(req);
    if (!checkRateLimit(uploadIp, "upload", 50, 60 * 60 * 1000)) {
      res.writeHead(429);
      res.end(JSON.stringify({ error: "too many uploads, try again later" }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405);
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    const uploadSession = getRequestUser(req);
    if (!uploadSession) {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (isBanned(uploadSession.email)) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "banned" }));
      return;
    }
    const isBanner = url.searchParams.get("banner") === "1";
    if (
      (url.searchParams.get("avatar") !== "1" || isBanner) &&
      isMuted(uploadSession.email)
    ) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "you are muted" }));
      return;
    }

    const form = formidable({ maxFileSize: 50 * 1024 * 1024 });
    form.parse(req, async (err, fields, files) => {
      if (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      try {
        if (!files.file || !files.file[0]) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "No file uploaded" }));
          return;
        }

        const file = files.file[0];
        if (isBanner) {
          if (file.size > 5 * 1024 * 1024) {
            res.writeHead(413);
            res.end(JSON.stringify({ error: "banner must be 5 MB or smaller" }));
            return;
          }
          const bannerBuffer = await readFile(file.filepath);
          const bannerType = imageTypeOf(bannerBuffer);
          if (!bannerType) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "banner must be a PNG, JPEG, WebP or GIF" }));
            return;
          }
          const bannerKey = `banners/${Date.now()}-${randomBytes(6).toString("hex")}${bannerType.ext}`;
          await s3.send(
            new PutObjectCommand({
              Bucket: process.env.AWS_S3_BUCKET,
              Key: bannerKey,
              Body: bannerBuffer,
              ContentType: bannerType.mime,
              ACL: "public-read",
            }),
          );
          const bannerUrl = `${process.env.AWS_S3_PUBLIC_URL}/${bannerKey}`;
          const previousKey = setProfileBanner(uploadSession.email, { url: bannerUrl, key: bannerKey });
          await deleteBannerObject(previousKey);
          announceProfileChange(uploadSession.email);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ url: bannerUrl }));
          return;
        }
        const isAvatar = url.searchParams.get("avatar") === "1";
        const imageTypes = [
          "image/jpeg",
          "image/png",
          "image/gif",
          "image/webp",
        ];
        const allowedTypes = isAvatar
          ? imageTypes
          : [
            ...imageTypes,
            "video/mp4",
            "video/quicktime",
            "audio/mpeg",
            "audio/ogg",
            "audio/wav",
            "application/pdf",
            "text/plain",
            "text/markdown",
            "application/zip",
            "application/x-rar-compressed",
            "application/x-7z-compressed",
            "application/x-tar",
            "application/gzip",
            "application/json",
            "text/csv",
            "image/vnd.adobe.photoshop",
            "application/figma",
          ];
        if (!allowedTypes.includes(file.mimetype)) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "file type not allowed" }));
          return;
        }

        const fileBuffer = await readFile(file.filepath);
        const detectedType = imageTypeOf(fileBuffer);
        const imageUpload = imageTypes.includes(file.mimetype);
        if (imageUpload && (!detectedType || detectedType.mime !== file.mimetype)) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "file content does not match its image type" }));
          return;
        }
        const ext = extname(file.originalFilename || "")
          .toLowerCase()
          .replace(/[^a-z0-9.]/g, "")
          .slice(0, 10);
        const folder = isAvatar ? "avatars" : "uploads";
        const key = `${folder}/${Date.now()}-${randomBytes(6).toString("hex")}${ext}`;

        await s3.send(
          new PutObjectCommand({
            Bucket: process.env.AWS_S3_BUCKET,
            Key: key,
            Body: fileBuffer,
            ContentType: detectedType?.mime || file.mimetype,
            ContentDisposition: imageUpload ? "inline" : "attachment",
            ACL: "public-read",
          }),
        );

        const publicUrl = `${process.env.AWS_S3_PUBLIC_URL}/${key}`;

        const userEmail = uploadSession.email;
        const uUsername = fields.username?.[0] || "unknown";
        await appendFile(
          "uploads.log",
          `${new Date().toISOString()}: ${userEmail} (${uUsername}): ${publicUrl}\n`,
        );

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ url: publicUrl }));
      } catch (e) {
        console.error("Upload error:", e);
        res.writeHead(500);
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (url.pathname === "/announcement" && req.method === "GET") {
    let announcement = {};
    try { announcement = JSON.parse(getSetting("site_announcement") || "{}"); } catch {}
    sendJson(res, 200, announcement && announcement.enabled ? announcement : { enabled: false });
    return;
  }

  if (url.pathname === "/admin/announcement" && req.method === "POST") {
    let payload;
    try { payload = await readJsonRequest(req, 8 * 1024); }
    catch (error) { sendJson(res, error.statusCode || 400, { success: false, error: "invalid request" }); return; }
    const sess = getRequestUser(req);
    if (!sess || !["admin", "owner"].includes(getRole(sess.email))) {
      sendJson(res, 403, { success: false, error: "forbidden" });
      return;
    }
    if (payload.enabled === false) {
      setSetting("site_announcement", JSON.stringify({ enabled: false }));
      sendJson(res, 200, { success: true, enabled: false });
      return;
    }
    const message = typeof payload.message === "string" ? payload.message.trim().slice(0, 240) : "";
    const types = ["info", "success", "warning", "urgent"];
    const colors = ["pink", "blue", "green", "yellow", "red", "purple"];
    if (!message || !types.includes(payload.type) || !colors.includes(payload.color) || typeof payload.hideable !== "boolean") {
      sendJson(res, 400, { success: false, error: "enter a message and choose valid banner options" });
      return;
    }
    const announcement = { enabled: true, message, type: payload.type, color: payload.color, hideable: payload.hideable, id: randomUUID() };
    setSetting("site_announcement", JSON.stringify(announcement));
    req.actionAuditDetails = { type: announcement.type, color: announcement.color, hideable: announcement.hideable };
    sendJson(res, 200, { success: true, announcement });
    return;
  }

  if (url.pathname === "/maintenance") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(maintenanceState()),
    );
    return;
  }

  if (url.pathname === "/config") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ port: PORT }));
    return;
  }

  if (url.pathname === "/stats") {
    const statsUser = getRequestUser(req);
    const statsRole = statsUser ? getRole(statsUser.email) : "user";
    const forceRefresh = url.searchParams.get("refresh") === "1";
    if (!statsUser || (forceRefresh && !["admin", "owner"].includes(statsRole))) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return;
    }
    if (statsDisabled && !["mod", "admin", "owner"].includes(statsRole)) {
      sendJson(res, 200, { disabled: true });
      return;
    }
    if (forceRefresh) {
      if (!checkRateLimit(statsUser.email, "admin-stats-refresh", 6, 60 * 1000)) {
        res.writeHead(429, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "rate limited" }));
        return;
      }
      statsCacheTime = 0;
    }
    if (!statsCache || Date.now() - statsCacheTime > 10 * 60 * 1000) {
      // share a single in-flight promise among concurrent cold-cache requests
      if (!statsFetchPromise) {
        statsFetchPromise = (async () => {
          const db = getDbStats();
          let totalSize = 0,
            uploads = 0;
          let token;
          do {
            const r = await s3.send(
              new ListObjectsV2Command({
                Bucket: process.env.AWS_S3_BUCKET,
                ContinuationToken: token,
              }),
            );
            for (const obj of r.Contents ?? []) {
              totalSize += obj.Size;
              if (obj.Key.startsWith("uploads/")) uploads++;
            }
            token = r.IsTruncated ? r.NextContinuationToken : null;
          } while (token);
          // only cache on full success
          statsCache = {
            users: db.users,
            messages: db.messages,
            emoji: db.emoji,
            totalSize,
            uploads,
            updatedAt: new Date().toISOString(),
          };
          statsCacheTime = Date.now();
          return statsCache;
        })()
          .catch((e) => {
            console.error("stats fetch failed:", e.message);
            return statsCache; // return stale cache or null on first failure
          })
          .finally(() => {
            statsFetchPromise = null;
          });
      }
      await statsFetchPromise;
    }
    if (!statsCache) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "stats unavailable" }));
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify({ ...statsCache, ...getDbStats(), ...getActivityStats(Date.now() - 15 * 86400000), disabled: statsDisabled }));
    return;
  }

  if (url.pathname === "/online" && req.method === "GET") {
    if (!checkRateLimit(getClientIp(req), "online", 30, 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify({ count: onlineUserCount() }));
    return;
  }

  if (url.pathname === "/version") {
    const versionIp = getClientIp(req);
    if (!checkRateLimit(versionIp, "version", 30, 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return;
    }
    const versionUser = getRequestUser(req);
    const versionRole = versionUser ? getRole(versionUser.email) : "user";
    const forceRefresh =
      url.searchParams.get("refresh") === "1" &&
      ["admin", "owner"].includes(versionRole);
    const vStatus = await getVersionStatus(forceRefresh);
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(vStatus));
    return;
  }

  if (url.pathname === "/channels") {
    res.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'no-store'
    });
    const channels = listChannels()
    res.end(JSON.stringify({channels}))
    return;
  }
  if (url.pathname === "/reports" && req.method === "POST") {
    const user = getRequestUser(req);
    if (!user) {
      sendJson(res, 401, { error: "sign in to submit a report" });
      return;
    }

    try {
      const payload = await readJsonRequest(req, 12 * 1024);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        sendJson(res, 400, { error: "invalid report request" });
        return;
      }
      const allowedReasons = new Set(["spam", "harassment", "hateful_abusive", "inappropriate", "threats", "other"]);
      const reason = typeof payload.reason === "string" ? payload.reason : "";
      const note = typeof payload.note === "string" ? payload.note.trim() : "";
      if (!allowedReasons.has(reason)) {
        sendJson(res, 400, { error: "choose a valid report reason" });
        return;
      }
      if (payload.note !== undefined && typeof payload.note !== "string") {
        sendJson(res, 400, { error: "report note must be text" });
        return;
      }
      if (note.length > 500) {
        sendJson(res, 400, { error: "report note must be 500 characters or fewer" });
        return;
      }

      const reporterEmail = normalizeEmail(user.email);
      let reporterUsername = getStoredUsername(reporterEmail);
      if (!reporterUsername) {
        reporterUsername = [...io.sockets.sockets.values()].find(socket => normalizeEmail(socket.userEmail) === reporterEmail)?.username || reporterEmail.split("@")[0];
      }
      const targets = ["messageId", "targetUsername", "dmMessageId", "privateMessageId"].filter(key => payload[key] !== undefined);
      const targetType = typeof payload.dmMessageId === "string" ? "dm_message"
        : typeof payload.privateMessageId === "string" ? "private_message"
        : typeof payload.messageId === "string" ? "message" : typeof payload.targetUsername === "string" ? "account" : null;
      if (!targetType || targets.length !== 1) {
        sendJson(res, 400, { error: "report exactly one message or account" });
        return;
      }

      let targetKey;
      let targetEmail = null;
      let targetUsername = null;
      let snapshot;
      if (targetType === "dm_message") {
        if (user.clerkSessionId && !await isClerkSessionActive(user.clerkSessionId)) {
          sendJson(res, 401, { error: "session expired" });
          return;
        }
        const evidence = directMessages.reportEvidence(user, payload.dmMessageId);
        ({ targetKey, targetEmail, targetUsername, snapshot } = evidence);
      } else if (targetType === "private_message") {
        if (user.clerkSessionId && !await isClerkSessionActive(user.clerkSessionId)) {
          sendJson(res, 401, { error: "session expired" });
          return;
        }
        const evidence = privateChannels.reportEvidence(user, payload.privateMessageId);
        ({ targetKey, targetEmail, targetUsername, snapshot } = evidence);
      } else if (targetType === "message") {
        const messageId = payload.messageId.trim();
        if (!messageId || messageId.length > 80) {
          sendJson(res, 400, { error: "invalid message" });
          return;
        }
        const message = getMessageById(messageId);
        if (!message || message.system || !message.ownerEmail) {
          sendJson(res, 404, { error: "message not found" });
          return;
        }
        targetEmail = normalizeEmail(message.ownerEmail);
        if (targetEmail === reporterEmail) {
          sendJson(res, 400, { error: "you cannot report your own message" });
          return;
        }
        targetKey = message.id;
        targetUsername = message.username || getStoredUsername(targetEmail) || targetEmail.split("@")[0];
        snapshot = {
          messageId: message.id,
          authorUsername: targetUsername,
          authorEmail: targetEmail,
          text: message.text,
          image: message.image,
          channel: message.channel || "main",
          time: message.time,
        };
      } else {
        const requestedUsername = normalizeHandle(payload.targetUsername);
        if (!isValidHandle(requestedUsername)) {
          sendJson(res, 400, { error: "invalid account" });
          return;
        }
        targetEmail = normalizeEmail(getEmailByHandle(requestedUsername));
        if (!targetEmail) {
          sendJson(res, 404, { error: "account not found" });
          return;
        }
        if (targetEmail === reporterEmail) {
          sendJson(res, 400, { error: "you cannot report your own account" });
          return;
        }
        targetUsername = targetUsername || getStoredUsername(targetEmail) || requestedUsername;
        targetKey = targetEmail;
        snapshot = { username: targetUsername, email: targetEmail };
      }

      const clientIp = getClientIp(req);
      if (!checkRateLimit(reporterEmail, "report-submit-user", 5, 10 * 60 * 1000) ||
          !checkRateLimit(clientIp, "report-submit-ip", 20, 10 * 60 * 1000)) {
        sendJson(res, 429, { error: "too many reports, try again later" });
        return;
      }
      if (hasOpenReport(reporterEmail, targetType, targetKey)) {
        sendJson(res, 409, { error: "you already have an open report for this target" });
        return;
      }

      const reportId = createReport({
        createdAt: Date.now(),
        targetType,
        targetKey,
        targetUsername,
        targetEmail,
        reporterEmail,
        reporterUsername,
        reporterRole: getRole(reporterEmail),
        reason,
        note,
        snapshot,
      });
      sendJson(res, 201, { success: true, reportId });
    } catch (error) {
      if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") {
        sendJson(res, 409, { error: "you already have an open report for this target" });
      } else {
        sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "could not submit report" });
        if (!error.statusCode) console.error("report submission failed:", error);
      }
    }
    return;
  }

  if (url.pathname === "/admin/reports/count" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    sendJson(res, 200, { count: getOpenReportCount() });
    return;
  }

  if (url.pathname === "/admin/reports/stats" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["admin", "owner"].includes(role)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    sendJson(res, 200, getReportStats());
    return;
  }

  if (url.pathname === "/admin/reports/data" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    const status = url.searchParams.get("status") || "open";
    if (!["open", "resolved", "dismissed", "all"].includes(status)) {
      sendJson(res, 400, { error: "invalid report status" });
      return;
    }
    const pageValue = Number(url.searchParams.get("page") || 1);
    if (!Number.isSafeInteger(pageValue) || pageValue < 1) {
      sendJson(res, 400, { error: "invalid page" });
      return;
    }
    const result = getReports({
      page: Math.min(1_000_000, pageValue),
      pageSize: 50,
      status,
      search: url.searchParams.get("search") || "",
    });
    sendJson(res, 200, result);
    return;
  }

  const reportActionMatch = url.pathname.match(/^\/admin\/reports\/(\d+)(?:\/(note|status))?$/);
  if (reportActionMatch) {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    const reportId = Number(reportActionMatch[1]);
    const action = reportActionMatch[2];
    const mutationAction = req.method === "DELETE" && !action ? "report.delete"
      : req.method === "POST" && action === "note" ? "report.note"
        : req.method === "POST" && action === "status" ? "report.status_change" : null;
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      if (user && mutationAction && checkRateLimit(user.email, "report-denied-audit", 1, 60_000)) {
        recordReportAction(user, role, mutationAction, `report #${reportId}`, "denied", { reportId, failure: "forbidden" });
      }
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    if (!Number.isSafeInteger(reportId) || reportId < 1) {
      if (mutationAction) recordReportAction(user, role, mutationAction, `report #${reportId}`, "failed", { failure: "invalid report ID" });
      sendJson(res, 400, { error: "invalid report ID" });
      return;
    }

    if (req.method === "GET" && !action) {
      const report = getReportById(reportId);
      if (!report) sendJson(res, 404, { error: "report not found" });
      else sendJson(res, 200, { report: directMessages.staffReport(report) });
      return;
    }

    if (req.method === "POST" && action === "note") {
      try {
        const payload = await readJsonRequest(req, 8 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: "invalid note request" });
          sendJson(res, 400, { error: "invalid note request" });
          return;
        }
        const note = typeof payload.note === "string" ? payload.note.trim() : "";
        if (!note || note.length > 1000) {
          recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: "invalid note length" });
          sendJson(res, 400, { error: "internal note must be between 1 and 1000 characters" });
          return;
        }
        const report = getReportById(reportId);
        if (!report) {
          recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: "report not found" });
          sendJson(res, 404, { error: "report not found" });
          return;
        }
        const actorEmail = normalizeEmail(user.email);
        const actorUsername = getStoredUsername(actorEmail) || actorEmail.split("@")[0];
        const added = addReportNote(reportId, {
          actorEmail,
          actorUsername,
          actorRole: role,
          note,
        });
        recordReportAction(user, role, "report.note", report.targetUsername || report.targetEmail || `report #${reportId}`, "success", { reportId, noteId: added.id });
        sendJson(res, 201, { success: true, report: getReportById(reportId) });
      } catch (error) {
        recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: error.message || "could not save internal note" });
        sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "could not save internal note" });
        if (!error.statusCode) console.error("report note failed:", error);
      }
      return;
    }

    if (req.method === "POST" && action === "status") {
      try {
        const payload = await readJsonRequest(req, 8 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, failure: "invalid status request" });
          sendJson(res, 400, { error: "invalid status request" });
          return;
        }
        if (!["open", "resolved", "dismissed"].includes(payload.status)) {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, failure: "invalid report status" });
          sendJson(res, 400, { error: "invalid report status" });
          return;
        }
        const report = getReportById(reportId);
        if (!report) {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, status: payload.status, failure: "report not found" });
          sendJson(res, 404, { error: "report not found" });
          return;
        }
        if (report.status === payload.status) {
          sendJson(res, 200, { success: true, report });
          return;
        }
        const updated = updateReportStatus(reportId, payload.status);
        const actionName = payload.status === "open" ? "report.reopen"
          : payload.status === "resolved" ? "report.resolve" : "report.dismiss";
        recordReportAction(user, role, actionName, report.targetUsername || report.targetEmail || `report #${reportId}`, "success", { reportId, previousStatus: updated.previousStatus, status: payload.status });
        sendJson(res, 200, { success: true, report: getReportById(reportId) });
      } catch (error) {
        if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, failure: "another open report exists for this reporter and target" });
          sendJson(res, 409, { error: "another open report already exists for this reporter and target" });
        } else {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, failure: error.message || "could not update report" });
          sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "could not update report" });
          if (!error.statusCode) console.error("report status update failed:", error);
        }
      }
      return;
    }

    if (req.method === "DELETE" && !action) {
      if (!["admin", "owner"].includes(role)) {
        recordReportAction(user, role, "report.delete", `report #${reportId}`, "denied", { reportId, failure: "only admins and owners can delete reports" });
        sendJson(res, 403, { error: "only admins and owners can permanently delete reports" });
        return;
      }
      const report = deleteReport(reportId);
      if (!report) {
        recordReportAction(user, role, "report.delete", `report #${reportId}`, "failed", { reportId, failure: "report not found" });
        sendJson(res, 404, { error: "report not found" });
        return;
      }
      recordReportAction(user, role, "report.delete", report.targetUsername || report.targetEmail || `report #${reportId}`, "success", { reportId, targetType: report.targetType, previousStatus: report.status });
      sendJson(res, 200, { success: true });
      return;
    }

    sendJson(res, 405, { error: "method not allowed" });
    return;
  }

  if (url.pathname === "/admin/logs/data" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["admin", "owner"].includes(role)) {
      res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return;
    }

    const categories = new Set(["accounts", "content", "customization", "emoji", "moderation", "settings", "verification"]);
    const rawCategory = url.searchParams.get("category") || "";
    if (rawCategory && !categories.has(rawCategory)) {
      res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "invalid category" }));
      return;
    }
    const parseBound = value => {
      if (value === null || value === "") return null;
      const number = Number(value);
      return Number.isSafeInteger(number) && number >= 0 ? number : NaN;
    };
    const from = parseBound(url.searchParams.get("from"));
    const to = parseBound(url.searchParams.get("to"));
    if (Number.isNaN(from) || Number.isNaN(to) || (from !== null && to !== null && to < from)) {
      res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "invalid date range" }));
      return;
    }
    const page = Math.min(1_000_000, Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
    const result = getActionLogs({
      page,
      pageSize: 50,
      search: url.searchParams.get("search") || "",
      category: rawCategory,
      from,
      to,
    });
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ ...result, totalPages: Math.max(1, Math.ceil(result.total / result.pageSize)) }));
    return;
  }

  if (url.pathname === "/admin/emoji/list" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return

    const emojis = getCustomEmoji()
    const uploadedAt = new Map()
    if (process.env.AWS_S3_BUCKET) {
      try {
        let continuationToken
        do {
          const result = await s3.send(new ListObjectsV2Command({
            Bucket: process.env.AWS_S3_BUCKET,
            Prefix: "emojis/",
            ContinuationToken: continuationToken,
          }))
          for (const object of result.Contents ?? []) {
            const filename = object.Key.split("/").pop()
            if (!filename || !object.LastModified) continue
            const ext = extname(filename)
            const shortcode = `:${filename.slice(0, ext ? -ext.length : undefined)}:`
            uploadedAt.set(shortcode, object.LastModified.toISOString())
          }
          continuationToken = result.IsTruncated ? result.NextContinuationToken : null
        } while (continuationToken)
      } catch (error) {
        console.error("failed to fetch emoji upload dates:", error)
      }
    }
    const emojiList = Object.entries(emojis)
      .map(([shortcode, url]) => ({shortcode, url, uploadedAt: uploadedAt.get(shortcode) ?? null}))
      .sort((a,b) => a.shortcode.localeCompare(b.shortcode))

    res.writeHead(200, {'content-type': 'application/json'})
    res.end(JSON.stringify({emojis: emojiList}))
    return
  }

  if (["/admin/emoji/add", "/admin/emoji/replace"].includes(url.pathname) && req.method === "POST") {
    const user = getRequestUser(req);
    const send = (status, data) => {
      res.writeHead(status, {"content-type": "application/json"});
      res.end(JSON.stringify(data));
    };
    if (!user || !["admin", "owner"].includes(getRole(user.email))) {
      send(403, {success: false, error: "forbidden"});
      return;
    }
    if (!process.env.AWS_S3_BUCKET || !process.env.AWS_S3_PUBLIC_URL) {
      send(503, {success: false, error: "emoji storage is not configured"});
      return;
    }
    if (!checkRateLimit(user.email, "admin-emoji-upload", 30, 60 * 60 * 1000)) {
      send(429, {success: false, error: "too many emoji uploads, try again later"});
      return;
    }
    const replacing = url.pathname === "/admin/emoji/replace";
    const maxFileSize = 2 * 1024 * 1024;
    const form = formidable({maxFiles: 1, maxFileSize, maxTotalFileSize: maxFileSize,
      maxFields: 1, maxFieldsSize: 1024, allowEmptyFiles: false, minFileSize: 1});
    const tempFiles = new Set();
    form.on("fileBegin", (_name, file) => tempFiles.add(file.filepath));
    form.parse(req, async (err, fields, files) => {
      try {
        if (err) {
          send(400, {success: false, error: "upload one image up to 2 MB"});
          return;
        }
        const file = files.file?.[0];
        const input = fields.shortcode?.[0];
        req.actionAuditPayload = {
          shortcode: typeof input === "string" ? input.trim().slice(0, 80) : "",
        };
        if (!file || Object.values(files).flat().length !== 1 || typeof input !== "string") {
          send(400, {success: false, error: "an image and shortcode are required"});
          return;
        }
        const name = replacing ? input : input.trim().toLowerCase();
        const shortcode = ":" + name + ":";
        if (!replacing && !/^[a-z0-9_]{1,32}$/.test(name)) {
          send(400, {success: false, error: "use 1–32 lowercase letters, numbers, or underscores"});
          return;
        }
        const body = await readFile(file.filepath);
        const type = imageTypeOf(body);
        if (!type || body.length > maxFileSize || file.mimetype !== type.mime) {
          send(400, {success: false, error: "upload a PNG, GIF, WebP, or JPEG image up to 2 MB"});
          return;
        }
        await withEmojiMutation(async () => {
          // Check again after upload parsing and while holding the mutation queue.
          const currentUser = getRequestUser(req);
          if (!currentUser || !["admin", "owner"].includes(getRole(currentUser.email))) {
            send(403, {success: false, error: "forbidden"});
            return;
          }
          const existing = getCustomEmoji();
          const currentUrl = Object.hasOwn(existing, shortcode) ? existing[shortcode] : null;
          if (replacing ? !currentUrl : !!currentUrl) {
            send(replacing ? 404 : 409, {success: false,
              error: replacing ? "emoji not found" : "that shortcode is already in use"});
            return;
          }
          const key = replacing ? emojiStorageKey(currentUrl) : "emojis/" + name + type.ext;
          await s3.send(new PutObjectCommand({
            Bucket: process.env.AWS_S3_BUCKET, Key: key, Body: body,
            ContentType: type.mime, CacheControl: "no-cache",
          }));
          const publicUrl = process.env.AWS_S3_PUBLIC_URL.replace(/\/+$/, "") + "/" + key + "?v=" + randomUUID();
          addCustomEmoji(shortcode, publicUrl);
          io.emit("emojiUpdate", getCustomEmoji());
          send(200, {success: true, emoji: {shortcode, url: publicUrl}});
        });
      } catch (e) {
        console.error("emoji upload failed:", e);
        if (!res.writableEnded) send(500, {success: false, error: "failed to save emoji"});
      } finally {
        await Promise.allSettled([...tempFiles].map(path => unlink(path)));
      }
    });
    return;
  }

  if (url.pathname === "/admin/emoji/delete" && req.method === "POST") {
    const send = (status, data) => {
      res.writeHead(status, {"content-type": "application/json"});
      res.end(JSON.stringify(data));
    };
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body) > 4096) {
        tooLarge = true;
        send(413, {success: false, error: "request too large"});
      }
    });
    req.on("end", async () => {
      if (tooLarge) return;
      let payload;
      try { payload = JSON.parse(body); }
      catch { send(400, {success: false, error: "invalid request"}); return; }
      try {
        await withEmojiMutation(async () => {
          const sess = getRequestUser(req);
          if (!sess || !["admin", "owner"].includes(getRole(sess.email))) {
            send(403, {success: false, error: "forbidden"});
            return;
          }
          const shortcode = payload.shortcode;
          const existing = getCustomEmoji();
          if (typeof shortcode !== "string" || !Object.hasOwn(existing, shortcode)) {
            send(404, {success: false, error: "emoji not found"});
            return;
          }
          if (!process.env.AWS_S3_BUCKET || !process.env.AWS_S3_PUBLIC_URL) {
            send(503, {success: false, error: "emoji storage is not configured"});
            return;
          }
          await s3.send(new DeleteObjectCommand({
            Bucket: process.env.AWS_S3_BUCKET, Key: emojiStorageKey(existing[shortcode]),
          }));
          removeCustomEmoji(shortcode);
          io.emit("emojiUpdate", getCustomEmoji());
          send(200, {success: true});
        });
      } catch (e) {
        console.error("error deleting emoji:", e);
        send(500, {success: false, error: "failed to delete emoji; try again"});
      }
    });
    return;
  }

  if (url.pathname === "/admin/emoji/sync" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { success: false, error: "invalid request" });
      return;
    }
    const sess = getRequestUser(req);
    if (!sess || !["admin", "owner"].includes(getRole(sess.email))) {
      sendJson(res, 403, { success: false, error: "forbidden" });
      return;
    }
    try {
      const result = await syncEmojisFromS3();
      if (!result) {
        sendJson(res, 503, { success: false, error: "emoji storage is not configured" });
        return;
      }
      req.actionAuditDetails = result;
      sendJson(res, 200, { success: true, ...result });
    } catch (error) {
      console.error("emoji sync failed:", error);
      sendJson(res, 500, { success: false, error: "emoji sync failed; try again" });
    }
    return;
  }

  if (url.pathname === "/admin/stats-visibility" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return;
    }
    const sess = getRequestUser(req);
    if (!sess || getRole(sess.email) !== "owner") {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    if (typeof payload.disabled !== "boolean") {
      sendJson(res, 400, { error: "disabled state required" });
      return;
    }
    req.actionAuditDetails = { previousDisabled: statsDisabled };
    statsDisabled = payload.disabled;
    setSetting("stats_disabled", statsDisabled ? "1" : "0");
    io.emit("statsVisibility", statsDisabled);
    sendJson(res, 200, { success: true, disabled: statsDisabled });
    return;
  }

  if (url.pathname === "/admin/mutechat" && req.method === "POST") {
    let body = ""
    req.on('data', (d) => { body += d })
    req.on('end', async () => {
      try {
        const { muted: requestedMuted } = JSON.parse(body)
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : "user"
        if (!sess || sessRole !== "owner") {
          res.writeHead(403, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "forbidden" }))
          return
        }

        if (typeof requestedMuted !== "boolean") {
          res.writeHead(400, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "muted state required" }))
          return
        }

        req.actionAuditDetails = { previousMuted: chatMuted };
        chatMuted = requestedMuted
        setSetting("chat_muted", chatMuted ? "1" : "0")
        if (chatMuted) {
          io.emit('mutechat', 'chat has been muted')
        } else {
          io.emit('unmutechat')
        }

        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ success: true, muted: chatMuted }))
      } catch (e) {
        res.writeHead(400, { "content-type": 'application/json' })
        res.end(JSON.stringify({ error: "invalid request" }))
      }
    })
    return
  }

  if (url.pathname === "/admin/maintenance" && req.method === "POST") {
    let payload
    try {
      payload = await readJsonRequest(req, 4 * 1024)
    } catch (e) {
      sendJson(res, e.statusCode || 400, { error: 'invalid request' })
      return
    }
    const sess = getRequestUser(req)
    if (!sess || getRole(sess.email) !== "owner") {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    const reasonText = typeof payload?.reason === 'string' ? payload.reason.trim().slice(0, 500) : ''
    const minutes = payload?.minutes == null ? 0 : Number(payload.minutes)
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_MAINTENANCE_MINUTES) {
      sendJson(res, 400, { error: 'invalid duration' })
      return
    }
    if (payload?.edit === true && (!maintenance || !reasonText)) {
      sendJson(res, 409, { error: maintenance ? 'reason required' : 'maintenance is off' })
      return
    }

    req.actionAuditDetails = { previouslyEnabled: maintenance, previousReason: reason || null }
    if (!reasonText) disableMaintenance()
    else if (payload?.edit === true) updateMaintenanceReason(reasonText)
    else enableMaintenance(reasonText, minutes ? Date.now() + minutes * 60 * 1000 : null)

    sendJson(res, 200, { success: true, ...maintenanceState() })
    return
  }

  if (url.pathname === "/admin/clear" && req.method === "POST") {
    let body = ""
    req.on("data", (d) => { body += d })
    req.on('end', async () => {
      try {
        const { channel } = JSON.parse(body)
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : 'user'
        if (!sess || !['owner', 'admin'].includes(sessRole)) {
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'forbidden' }))
          return
        }

        const targetChannel = channel || 'main'
        if (typeof targetChannel !== 'string' || !channelExists(targetChannel)) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid channel' }))
          return
        }
        req.actionAuditTarget = targetChannel;
        req.actionAuditDetails = {
          messagesRemoved: db.prepare("SELECT COUNT(*) AS count FROM messages WHERE channel = ?").get(targetChannel).count,
        };
        clearMessages(targetChannel)
        io.to(roomOf(targetChannel)).emit('clear')

        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true }))
      } catch (e) {
        res.writeHead(400, { 'content-type': "application/json" })
        res.end(JSON.stringify({ error: 'invalid request' }))
      }
    })
    return
  }

  if (["/admin/verify", "/admin/unverify", "/admin/redverify", "/admin/unredverify"].includes(url.pathname) && req.method === "POST") {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
        return;
      }
      const sess = getRequestUser(req);
      if (!sess || getRole(sess.email) !== 'owner') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (typeof payload.email !== 'string' || !payload.email.trim()) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return;
      }
      const targetEmail = normalizeEmail(payload.email);
      const regular = ['/admin/verify', '/admin/unverify'].includes(url.pathname);
      const currentRole = getRole(targetEmail);
      req.actionAuditDetails = {
        previousRole: currentRole,
        grantModerator: payload.grantModerator === true,
        previouslyVerified: isVerified(targetEmail),
        previouslyRedVerified: isRedVerified(targetEmail),
      };
      if (payload.grantModerator !== undefined && typeof payload.grantModerator !== 'boolean') {
        sendJson(res, 400, { error: 'moderator permission choice must be a boolean' });
        return;
      }
      if (payload.grantModerator === true && url.pathname !== '/admin/verify') {
        sendJson(res, 400, { error: 'moderator permissions can only be granted with regular verification' });
        return;
      }
      const newRole = url.pathname === '/admin/verify' && payload.grantModerator === true && currentRole === 'user'
        ? 'mod' : url.pathname === '/admin/unverify' && currentRole === 'mod' ? 'user' : currentRole;
      req.actionAuditDetails.newRole = newRole;
      try {
        // Clerk remains the source of truth when verification changes a role.
        // Sync it first so a failed request cannot leave a local promotion behind.
        if (newRole !== currentRole) {
          const list = await clerk.users.getUserList({ emailAddress: [targetEmail], limit: 1 });
          const clerkUser = list.data?.[0];
          if (!clerkUser) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'no Clerk account found' }));
            return;
          }
          await clerk.users.updateUserMetadata(clerkUser.id, { publicMetadata: { role: newRole } });
          setRole(targetEmail, newRole);
        }
        if (url.pathname === '/admin/verify') setVerified(targetEmail);
        if (url.pathname === '/admin/unverify') removeVerified(targetEmail);
        if (url.pathname === '/admin/redverify') {
          setRedVerified(targetEmail);
          if (!getColor(targetEmail)) setUserColorEverywhere(targetEmail, RED_VERIFIED_COLOR);
        }
        if (url.pathname === '/admin/unredverify') {
          removeRedVerified(targetEmail);
          dropRedColorIfIneligible(targetEmail);
        }

        const verified = isVerified(targetEmail);
        const redVerified = isRedVerified(targetEmail);
        notifyVerificationChange(targetEmail, { role: currentRole,
          verified: req.actionAuditDetails.previouslyVerified,
          redVerified: req.actionAuditDetails.previouslyRedVerified }, regular ? "regular" : "red");
        for (const socket of io.sockets.sockets.values()) {
          if (['admin', 'owner'].includes(socket.userRole)) socket.emit('userVerificationChanged', targetEmail);
        }
        emitAllUserLists();
        emitAuthorProfile(targetEmail);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, role: newRole, verified, redVerified }));
      } catch (error) {
        console.error('verification update failed:', error);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'could not update verification. try again.' }));
      }
    });
    return;
  }

  if (url.pathname === "/admin/hide" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => setUserHidden(sess.email, payload.email, true));
    return;
  }

  if (url.pathname === "/admin/unhide" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => setUserHidden(sess.email, payload.email, false));
    return;
  }

  if (url.pathname === "/admin/user/color" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return;
    }
    const sess = getRequestUser(req);
    const sessRole = sess ? getRole(sess.email) : "user";
    if (!sess || !["admin", "owner"].includes(sessRole)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    if (typeof payload.email !== "string" || !payload.email.trim()) {
      sendJson(res, 400, { error: "email required" });
      return;
    }
    const targetEmail = normalizeEmail(payload.email);
    const roleValues = { user: 0, mod: 1, admin: 2, owner: 3 };
    if (targetEmail !== normalizeEmail(sess.email) && (roleValues[getRole(targetEmail)] ?? 0) >= roleValues[sessRole]) {
      sendJson(res, 403, { error: "you can only change colors for users with a lower role" });
      return;
    }
    const color = normalizeNameColor(payload.color, canUseRedColor(targetEmail));
    if (color === undefined) {
      sendJson(res, 400, { error: "enter a hex color, a color name or a pride flag" });
      return;
    }
    if (color && isBlockedColor(color)) {
      sendJson(res, 400, { error: "that color is too hard to read; choose another" });
      return;
    }
    req.actionAuditDetails = { previousColor: getColor(targetEmail), color: color || "default" };
    if (color) setColor(targetEmail, color);
    else deleteColor(targetEmail);
    forEachUserSocket(targetEmail, s => {
      s.cachedColor = color;
      s.emit("colorChanged", color);
    });
    emitAllUserLists();
    emitAuthorProfile(targetEmail);
    sendJson(res, 200, { success: true, color });
    return;
  }

  if (url.pathname === '/admin/user/info' && req.method === "GET") {
    try {
      const sessionId = parseCookies(req).session;
      const targetEmail = url.searchParams.get('email')

      const sess = sessionId ? getSession(sessionId) : null
      const sessRole = sess ? getRole(sess.email) : 'user'

      if (!sess || !["admin", 'owner'].includes(sessRole)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return
      }

      if (!targetEmail) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return
      }

      const role = getRole(targetEmail)
      const verified = isVerified(targetEmail)
      const redVerified = isRedVerified(targetEmail)
      const banned = isBanned(targetEmail)
      const banReason = banned ? getBanReason(targetEmail) : null
      const muteData = getMute(targetEmail)
      const muted = !!muteData && (muteData.until === null || muteData.until > Date.now())
      const muteReason = muteData?.reason || null
      const muteUntil = muteData?.until || null

      let username = null
      for (const [, s] of io.sockets.sockets) {
        if (s.userEmail === targetEmail && s.username) {
          username = s.username
          break
        }
      }
      if (!username) {
        username = getStoredUsername(targetEmail) || null;
      }

      const online = [...io.sockets.sockets.values()].some(
        s => s.userEmail === targetEmail && s.username
      );

      const messageCount = db.prepare(
        "SELECT COUNT(*) as count FROM messages WHERE owner_email = ?"
      ).get(targetEmail)?.count || 0;

      const profileData = getProfileData(targetEmail)
      let createdAt = null
      let joinedEstimated = true

      const firstMessage = db.prepare(
        "SELECT MIN(time) as first FROM messages WHERE owner_email = ?"
      ).get(targetEmail)
      if (firstMessage?.first) {
        createdAt = firstMessage.first
      }

      let clerkId = null
      let lastSignInAt = null
      let activeSessions = null;
      let twoFactorEnabled = null;
      let clerkBanned = null;
      let clerkUsername = null;

      try {
          const sessionRow = db.prepare(
            "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
          ).get(targetEmail)
          clerkId = sessionRow?.clerk_id || null

          if (!clerkId) {
            const list = await clerk.users.getUserList({
              emailAddress: [targetEmail],
              limit: 1
            })
            clerkId = list.data?.[0]?.id || null
          }

          if (clerkId) {
            const clerkUser = await clerk.users.getUser(clerkId);
            twoFactorEnabled = !!clerkUser.twoFactorEnabled;
            clerkBanned = !!clerkUser.banned;
            clerkUsername =
              clerkUser.username ||
              [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") ||
              null;
            lastSignInAt = clerkUser.lastSignInAt || null

            try {
              const sessionList = await clerk.sessions.getSessionList({
                userId: clerkId,
                status: 'active'
              });
              activeSessions = sessionList.totalCount ?? sessionList.data?.length ?? 0;
            } catch (e) {
              console.error('failed to fetch sessions:', e);
              activeSessions = null;
            }

            if (clerkUser.createdAt) {
              createdAt = clerkUser.createdAt
              joinedEstimated = false
            }
          }
      } catch (e) {
        console.error('failed to fetch clerk data: ', e)
      }

      username = username || clerkUsername || targetEmail.split("@")[0];

      const result = {
        email: targetEmail,
        username,
        handle: getHandle(targetEmail),
        handleHistory: getHandleHistory(targetEmail),
        role,
        hidden: isHidden(normalizeEmail(targetEmail)),
        color: getColor(targetEmail),
        verified,
        redVerified,
        online,
        avatar: getAvatar(targetEmail),
        profile: {
          bio: profileData.bio || '',
          pronouns: profileData.pronouns || '',
          status: profileData.status || '',
          lastSeen: online ? null : profileData.lastSeen,
          customStatus: customStatusFor(targetEmail, { includeHidden: true }),
        },
        profileBadges: getProfileBadges(targetEmail),
        moderationHistory: db.prepare(`SELECT id, occurred_at, actor_username, actor_role, action, outcome, details_json
          FROM action_logs WHERE target = ? COLLATE NOCASE AND category IN ('moderation', 'verification', 'accounts')
          ORDER BY occurred_at DESC, id DESC LIMIT 50`).all(targetEmail).map(row => {
            let details = {}; try { details = JSON.parse(row.details_json || '{}'); } catch {}
            return { id: row.id, time: row.occurred_at, actor: row.actor_username || 'staff',
              role: row.actor_role, action: row.action, outcome: row.outcome,
              reason: details.reason || '', duration: details.duration };
          }),
        reports: db.prepare(`SELECT id, created_at, status, target_type, reason FROM reports
          WHERE target_email = ? COLLATE NOCASE ORDER BY created_at DESC, id DESC LIMIT 50`).all(targetEmail),
        publicActivity: db.prepare(`SELECT m.id, m.time, m.text, m.image, m.channel, c.name AS channel_name
          FROM messages m LEFT JOIN channels c ON c.name = m.channel
          WHERE m.owner_email = ? AND COALESCE(m.system, 0) = 0
          ORDER BY m.time DESC LIMIT 50`).all(targetEmail),
        clerkId,
        createdAt,
        joinedEstimated,
        lastSignInAt,
        messageCount,
        activeSessions,
        clerkBanned,
        twoFactorEnabled,
        banned,
        banReason,
        muted,
        muteReason,
        muteUntil
      };

      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(result));
    } catch (e) {
      console.error('Error in /admin/user/info:', e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal server error' }));
    }
    return
  }

  if (url.pathname === "/admin/user/sessions" && req.method === "GET") {
    try {
      const sessionId = parseCookies(req).session;
      const targetEmail = url.searchParams.get('email')

      const sess = sessionId ? getSession(sessionId) : null
      const sessRole = sess ? getRole(sess.email) : 'user'

      if (!sess || !['admin', 'owner'].includes(sessRole)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return
      }

      if (!targetEmail) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return
      }


      let clerkId = null
      const sessionRow = db.prepare(
        "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
      ).get(targetEmail)
      clerkId = sessionRow?.clerk_id || null

      if (!clerkId) {
        try {
          const list = await clerk.users.getUserList({
            emailAddress: [targetEmail],
            limit: 1
          })
          clerkId = list.data?.[0]?.id || null
        } catch (e) {
          console.error('failed to fetch clerk id: ', e)
         }
      }

      if (!clerkId) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ sessions: [] }));
        return
      }

      try {
        const sessions = (await getActiveClerkSessions(clerkId)).map(s => ({
          id: s.id,
          status: s.status,
          lastActiveAt: s.lastActiveAt,
          createdAt: s.createdAt,
          clientType: s.latestActivity?.deviceType || 'unknown'
        }))

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ sessions }));
      } catch (e) {
        console.error('failed to fetch sessions', e)
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'failed to fetch sessions' }));
      }
    } catch (e) {
      console.error('endpoint error: ', e)
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal server error' }));
    }
    return
  }

  if (url.pathname === "/admin/user/ban" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = banUser(sess.email, payload.email, payload.reason);
      req.actionAuditDetails = { reason: result.reason };
      return {};
    });
    return;
  }

  if (url.pathname === "/admin/user/kick" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = kickUser(sess.email, payload.email, payload.reason);
      req.actionAuditDetails = { reason: result.reason };
      return { kicked: result.kicked };
    });
    return;
  }

  if (url.pathname === "/admin/user/mute" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = muteUser(sess.email, payload.email, payload.duration, payload.reason);
      req.actionAuditDetails = { reason: result.muteReason, duration: payload.duration ?? "indefinite" };
      return result;
    });
    return;
  }

  if (url.pathname === "/admin/user/unmute" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => unmuteUser(sess.email, payload.email));
    return;
  }

  if (url.pathname === "/admin/badges/catalog" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return;
    sendJson(res, 200, { catalog: listBadgeCatalog(), pickLimit: PICKED_BADGE_LIMIT });
    return;
  }

  if (url.pathname === "/admin/badges/catalog/add" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => addCatalogEntry(sess.email, payload));
    return;
  }

  if (url.pathname === "/admin/badges/catalog/update" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = updateCatalogEntry(sess.email, payload.id, payload);
      req.actionAuditDetails = { previousLabel: result.previous.label };
      return result;
    });
    return;
  }

  if (url.pathname === "/admin/badges/catalog/delete" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = deleteCatalogEntry(sess.email, payload.id);
      req.actionAuditTarget = result.badge.label;
      req.actionAuditDetails = { label: result.badge.label, removedFrom: result.removedFrom };
      return result;
    });
    return;
  }

  if (url.pathname === "/admin/customization" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return;
    const html = await renderPage("customization.html", {});
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(html);
    return;
  }

  if (url.pathname === "/admin/user/badge/add" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => addUserProfileBadge(sess.email, payload.email, payload));
    return;
  }

  if (url.pathname === "/admin/user/badge/remove" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = removeUserProfileBadge(sess.email, payload.email, payload.id);
      req.actionAuditDetails = { label: result.badge.label, emoji: result.badge.emoji || undefined };
      return result;
    });
    return;
  }

  if (url.pathname === "/admin/user/custom-status/clear" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => clearUserCustomStatus(sess.email, typeof payload.email === "string" ? payload.email : null));
    return;
  }

  if (url.pathname === "/admin/user/role" && req.method === "POST") {
    let body = ''
    req.on('data', (d) => { body += d });
    req.on('end', async () => {
      try {
        const { email: targetEmail, role: newRole } = JSON.parse(body);
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : 'user'

        if (!sess || !["admin", 'owner'].includes(sessRole)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ 'error': 'forbidden' }));
          return
        }

        if (!targetEmail || !newRole) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'email and role required' }));
          return
        }

        const validRoles = ['user', 'mod', 'admin', 'owner'];
        if (!validRoles.includes(newRole)) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid role' }));
          return
        }

        if (targetEmail === sess.email) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: "can't change your own role" }));
          return
        }

        if (sessRole === "admin" && !["user", "mod"].includes(newRole)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'admins can only promote to mod' }));
          return
        }

        const currentRole = getRole(targetEmail)
        const previousVerification = { role: currentRole, verified: isVerified(targetEmail), redVerified: isRedVerified(targetEmail) };
        req.actionAuditDetails = { previousRole: currentRole };
        if (currentRole === 'owner' && sessRole !== 'owner') {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'only owner can set/remove owner role' }));
          return
        }


        setRole(targetEmail, newRole)
        dropRedColorIfIneligible(targetEmail)

        try {
          const list = await clerk.users.getUserList({
            emailAddress: [targetEmail],
            limit: 1
          })
          const clerkUser = list.data?.[0]

          if (clerkUser) {
            await clerk.users.updateUserMetadata(clerkUser.id, {
              publicMetadata: { role: newRole }
            });
          }
        } catch (e) {
          console.error('failed to update clerk metadata', e);
        }
        forEachUserSocket(targetEmail, (s) => {
          s.userRole = newRole;
        })

        if (["mod", 'admin', 'owner'].includes(newRole)) {
          setVerified(targetEmail)
          forEachUserSocket(targetEmail, (s) => {
            s.cachedVerified = true
          });
        } else if (newRole === 'user') {
          if (currentRole === "mod") {
            removeVerified(targetEmail)
            forEachUserSocket(targetEmail, (s) => {
              s.cachedVerified = false
            })
          }
        }

        notifyVerificationChange(targetEmail, previousVerification);
        emitAuthorProfile(targetEmail);

        // Emit to admin users for auto-refresh
        for (const [, s] of io.sockets.sockets) {
          if (['admin', 'owner'].includes(s.userRole)) {
            s.emit('userRoleChanged', targetEmail);
          }
        }

        emitAllUserLists()

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        console.error('role endpoint error: ', e)
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
      }
    })
    return
  }

  if (url.pathname === "/admin/user/revoke-session" && req.method === "POST") {
    let body = ''
    req.on('data', (d) => { body += d });
    req.on('end', async () => {
      try {
        const { sessionId: targetSessionId } = JSON.parse(body)
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : "user"

        if (!sess || !['admin', 'owner'].includes(sessRole)) {
          res.writeHead(403, { "content-type": 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return
        }

        if (!targetSessionId) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'sessionId required' }));
          return
        }

        try {
          await clerk.sessions.revokeSession(targetSessionId)

          clerkSessionCache.set(targetSessionId, {
            active: false,
            checkedAt: Date.now()
          });

          for (const [, s] of io.sockets.sockets) {
            if (s.clerkSessionId === targetSessionId) {
              s.emit('kicked', 'session revoked by admin')
              s.skipLeaveMessage = true
              s.disconnect()
            }
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (e) {
          console.error('failed to revoke session: ', e);
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'failed to revoke session' }));
        }
      } catch (e) {
        console.error('revoke-session error: ', e);
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
      }
    })
    return
  }

  if (url.pathname === "/admin/user/revoke-all-sessions" && req.method === "POST") {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on('end', async () => {
      try {
        const { email: targetEmail } = JSON.parse(body);
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : 'user'

        if (!sess || !["admin", 'owner'].includes(sessRole)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return
        }

        if (!targetEmail) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'email required' }));
          return;
        }

        if (targetEmail === sess.email) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'cannot revoke your own sessions' }));
          return
        }


        let clerkId = null
        const sessionRow = db.prepare(
          "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
        ).get(targetEmail)
        clerkId = sessionRow?.clerk_id || null

        if (!clerkId) {
          try {
            const list = await clerk.users.getUserList({
              emailAddress: [targetEmail],
              limit: 1
            })
            clerkId = list.data?.[0]?.id || null;
          } catch (e) {
            console.error('failed to fetch clerk id: ', e);
          }
        }
        if (!clerkId) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true, revokedCount: 0 }));
          return
        }

        try {
          const activeSessions = await getActiveClerkSessions(clerkId);
          let revokedCount = 0;
          let failedCount = 0;

          for (const sess of activeSessions) {
            if (sess.status === "active") {
              try {
                await clerk.sessions.revokeSession(sess.id);
                clerkSessionCache.set(sess.id, {
                  active: false,
                  checkedAt: Date.now()
                })
                revokedCount++;
              } catch (e) {
                failedCount++;
                console.error(`failed to revoke session ${sess.id}: `, e)
              }
            }
          }

          forEachUserSocket(targetEmail, (s) => {
            s.emit('kicked', 'session revoked by admin')
            s.skipLeaveMessage = true
            s.disconnect()
          })

          res.writeHead(failedCount ? 500 : 200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(failedCount
            ? { error: `failed to revoke ${failedCount} session(s); ${revokedCount} revoked`, revokedCount, failedCount }
            : { success: true, revokedCount }));
        } catch (e) {
          console.error("Failed to revoke sessions:", e);
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "failed to revoke sessions" }));
        }
      } catch (e) {
        console.error("/admin/user/revoke-all-sessions error:", e);
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid request" }));
      }
    })
    return
  }

  if (url.pathname === "/admin/user/ban-clerk" && req.method === "POST") {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on('end', async () => {
      try {
        const { email: targetEmail } = JSON.parse(body);
        const sess = getRequestUser(req);
        const sessRole = sess ? getRole(sess.email) : "user";

        if (!sess || sessRole !== "owner") {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "owner only" }));
          return;
        }

        if (!targetEmail) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "email required" }));
          return;
        }

        if (targetEmail === sess.email) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "cannot ban yourself" }));
          return;
        }

        let clerkId = null;
        const sessionRow = db.prepare(
          "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
        ).get(targetEmail);
        clerkId = sessionRow?.clerk_id || null;

        if (!clerkId) {
          try {
            const list = await clerk.users.getUserList({
              emailAddress: [targetEmail],
              limit: 1
            });
            clerkId = list.data?.[0]?.id || null;
          } catch (e) {
            console.error("failed to find clerk id: ", e);
          }
        }

        if (!clerkId) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "no clerk account found" }));
          return;
        }
        try {
          await clerk.users.banUser(clerkId)

          addBan(targetEmail, 'clerk account banned')

          forEachUserSocket(targetEmail, (s) => {
            s.emit('banned', 'clerk account banned')
            s.skipLeaveMessage = true
            s.disconnect()
          })

          emitAllUserLists()

          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (e) {
          console.error('failed to clerk ban: ', e);
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'failed to ban' }));
        }
      } catch (e) {
        console.error('clerk ban endpoint error: ', e);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
      }
    })
    return
  }

  if (url.pathname === "/admin/user/unban" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => unbanUser(sess.email, payload.email));
    return;
  }

  if (url.pathname === "/admin/user/clerk-status" && req.method === "GET") {
    try {
      const sessionId = parseCookies(req).session;
      const targetEmail = url.searchParams.get('email')

      const sess = sessionId ? getSession(sessionId) : null
      const sessRole = sess ? getRole(sess.email) : 'user'

      if (!sess || !['admin', 'owner'].includes(sessRole)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }

      if (!targetEmail) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return;
      }


      try {
        const list = await clerk.users.getUserList({
          emailAddress: [targetEmail],
          limit: 1
        });
        const clerkUser = list.data?.[0];

        if (!clerkUser) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ clerkBanned: false }));
          return;
        }

        const clerkBanned = clerkUser.banned || false;

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ clerkBanned }));
      } catch (e) {
        console.error('failed to check clerk ban status:', e);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'failed to check clerk ban status' }));
      }
    } catch (e) {
      console.error('clerk status error:', e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'failed to check clerk ban status' }));
    }
    return
  }

  if (url.pathname === "/messages") {
    if (!getRequestUser(req)) {
      sendJson(res, 401, { error: "sign in required" });
      return;
    }
    const messagesIp = getClientIp(req);
    if (!checkRateLimit(messagesIp, "messages", 10, 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return;
    }
    const now2 = Date.now();
    if (!messagesCache || now2 - messagesCache.at > 5000) {
      const all = getAllHistory()
        .filter((m) => !m.system)
        .map(
          ({
            ownerEmail,
            isToken,
            system,
            mentions,
            verified,
            ...m
          }) => m,
        );
      messagesCache = { at: now2, body: JSON.stringify({ messages: all }) };
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "private, no-store" });
    res.end(messagesCache.body);
    return;
  }

  if (url.pathname === "/privacy") {
    const content = await readFile("../app/privacy.html"); // privacy.html is not included in this repo or project in general as it's mostly ai generated so it's not fair to include it in both this project or time stats
    res.writeHead(200, { "content-type": "text/html" });
    res.end(content);
    return;
  }

  if (url.pathname === "/terms") {
    const content = await readFile("../app/terms.html");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(content);
    return;
  }

  // kicked landing page: clears the session (and cookie) and shows the reason
  if (url.pathname === "/kicked") {
    const sessionId = parseCookies(req).session;
    if (sessionId) deleteSession(sessionId);
    const kickReason = url.searchParams.get("reason") || "no reason given";
    const html = await renderPage("kicked.html", {
      REASON: escapeHtml(kickReason),
    });
    res.writeHead(200, {
      "content-type": "text/html",
      "Set-Cookie": clearSessionCookie(),
    });
    res.end(html);
    return;
  }

  if (url.pathname === "/clerk-webhook" && req.method === "POST") {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", async () => {
      try {
        const rawBody = Buffer.concat(chunks);

        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        const fetchRequest = new Request(`http://internal${req.url}`, {
          method: "POST",
          headers,
          body: rawBody,
        });

        const event = await verifyWebhook(fetchRequest, {
          signingSecret: process.env.CLERK_WEBHOOK_SIGNING_SECRET,
        });

        if (
          event.type === "session.revoked" ||
          event.type === "session.ended" ||
          event.type === "session.removed"
        ) {
          const clerkSessionId = event.data.id;
          deleteSessionsByClerkId(clerkSessionId);
          for (const [, s] of io.sockets.sockets) {
            if (s.clerkSessionId === clerkSessionId) {
              s.emit("kicked", "your session was ended");
              s.skipLeaveMessage = true;
              s.disconnect();
            }
          }
          clerkSessionCache.set(clerkSessionId, { active: false, checkedAt: Date.now() });
        }

        if (event.type === "user.updated") {
          const primary = event.data.email_addresses?.find((e) => e.id === event.data.primary_email_address_id)?.email_address;
          const email = primary ? normalizeEmail(primary) : null;
          const handle = normalizeHandle(event.data.username ?? "");
          if (email && isValidHandle(handle) && handle !== getHandle(email)) {
            syncClerkHandle(email, handle, { changedAt: Date.now() });
          }
        }

        res.writeHead(200);
        res.end("ok");
      } catch (e) {
        console.error("clerk webhook error:", e);
        res.writeHead(400);
        res.end("invalid signature");
      }
    });
    return;
  }

  if (url.pathname === "/admin/reports" && req.method === "GET") {
    const staff = requireStaffPage(req, res);
    if (!staff) return;
    const html = await renderPage("reports.html", {
      ADMIN_NAV_LINKS: renderAdminNav(staff.role, "/admin/reports"),
      STAFF_ROLE: escapeHtml(staff.role),
    });
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(html);
    return;
  }

  if (url.pathname === "/admin" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return
    const html = await renderPage("admin.html", {})
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
    return
  }

  if (url.pathname === "/admin/users" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return
    const html = await renderPage("users.html", {})
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
    return
  }

  if (url.pathname === "/admin/emoji" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return
    const html = await renderPage("emoji.html", {})
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
    return
  }

  if (url.pathname === "/admin/logs" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return
    const html = await renderPage("logs.html", {})
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" })
    res.end(html)
    return
  }

  // server-side routing for the root page: pick login / ban / maintenance / chat
  // based on the cookie session, mirroring the socket auth middleware
  if (req.method === "GET" && url.pathname === "/") {
    const user = getRequestUser(req);

    if (!user) {
      const html = await renderPage("login.html", {
        CLERK_KEY: getClerkKey(req)
      });
      const headers = { "content-type": "text/html", "cache-control": "no-store" };
      if (parseCookies(req).session) headers["Set-Cookie"] = clearSessionCookie();
      res.writeHead(200, headers);
      res.end(html);
      return;
    }

    if (isBanned(user.email)) {
      const html = await renderPage("ban.html", {
        REASON: escapeHtml(getBanReason(user.email) || "no reason given"),
      });
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(html);
      return;
    }

    if (maintenance && !canBypassMaintenance(getRole(user.email))) {
      const html = await renderPage("maintenance.html", {
        REASON: reason ? `<p>${escapeHtml(reason)}</p>` : "",
      });
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(html);
      return;
    }
    // authenticated, not banned, not in maintenance → fall through to index.html
    const { background, strength } = getBackgroundSettings(user.email);
    const html = await renderPage("index.html", {
      CLERK_KEY: getClerkKey(req),
      SITE_BACKGROUND: `<script>window.INITIAL_BACKGROUND = ${JSON.stringify({ background, strength }).replace(/</g, "\\u003c")}</script>`,
    });
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(html);
    return;
  }

  if (req.method === "GET") {
    let filePath = url.pathname === "/" ? "/index.html" : url.pathname;
    try {
      const appDir = resolve(process.cwd(), "../app");
      const resolvedPath = resolve(appDir, `.${normalize(filePath)}`);
      if (
        resolvedPath !== appDir &&
        !resolvedPath.startsWith(`${appDir}${sep}`)
      ) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      const adminTemplates = new Map([
        ["admin.html", "/admin"], ["users.html", "/admin/users"],
        ["emoji.html", "/admin/emoji"], ["customization.html", "/admin/customization"], ["logs.html", "/admin/logs"], ["reports.html", "/admin/reports"],
      ]);
      const adminPath = adminTemplates.get(resolvedPath.slice(appDir.length + 1));
      if (adminPath) {
        res.writeHead(302, { Location: adminPath, "cache-control": "no-store" });
        res.end();
        return;
      }
      const data = await readFile(resolvedPath);
      const ext = extname(filePath);
      res.writeHead(200, { "content-type": types[ext] || "text/plain", "cache-control": "no-cache" });
      res.end(data);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(404);
        res.end("not found");
      }
    }
    return;
  }

  if (!res.headersSent) sendJson(res, 404, { error: "not found" });
});

scheduleMaintenanceEnd();
httpServer.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
