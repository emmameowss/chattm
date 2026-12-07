import { io } from "../context.js";
import { getProfileData, getHandle, getRecentUsers, isHidden, dmStore, getRole, setColor, deleteColor } from "../db/index.js";
import { normalizeHandle } from "../lib/handles.js";
import { canViewProfile } from "../lib/profile.js";
import { refreshDmProfiles, shownBadges, customStatusFor, profileStyles, emitAuthorProfile } from "./profiles.js";

export const roomOf = (ch) => "channel:" + ch;

export function isInvisible(email) {
  return ["invisible", "offline"].includes(getProfileData(email).status);
}

export function onlineUserCount() {
  const onlineEmails = new Set();
  for (const socket of io.sockets.sockets.values()) {
    if (socket.username && socket.userEmail && !isInvisible(socket.userEmail)) onlineEmails.add(socket.userEmail);
  }
  return onlineEmails.size;
}

export function emitOnlineUserCount() {
  io.emit("usercount", onlineUserCount());
}

export function emitAllUserLists() {
  emitUserList();
  refreshDmProfiles();
}

export function buildUserList(channel = "main", includeHidden = false) {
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

export function emitUserList() {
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

export function findSocketByHandle(name) {
  const handle = normalizeHandle(name);
  for (const [, s] of io.sockets.sockets) {
    if (s.handle && s.handle === handle) return s;
  }
  return null;
}

export function emitToUser(email, event, ...args) {
  for (const [, s] of io.sockets.sockets) {
    if (s.userEmail === email) s.emit(event, ...args);
  }
}

export function setUserColorEverywhere(email, color) {
  if (color) setColor(email, color);
  else deleteColor(email);
  forEachUserSocket(email, (s) => {
    s.cachedColor = color;
    s.emit("colorChanged", color);
  });
  emitAuthorProfile(email);
}

export function forEachUserSocket(email, callback) {
  for (const [, s] of io.sockets.sockets) {
    if (s.userEmail === email) callback(s);
  }
}
