import { clerk, io } from "../context.js";
import { getRole, getAvatar, setAvatar, getStoredUsername, getHandle, getColor, isVerified, isRedVerified, getProfileData, getMute, isBanned, isHidden, db } from "../db/index.js";
import { normalizeEmail } from "../lib/validation.js";
import { buildUserList } from "./presence.js";
import { emitAuthorProfile } from "./profiles.js";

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

export async function getActiveClerkSessions(userId) {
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

export async function buildAdminUserList() {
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
export function adminModerationFlags(users) {
  return users.map((user) => {
    const mute = getMute(user.email);
    const muted = !!mute && (mute.until === null || mute.until > Date.now());
    return { ...user, banned: isBanned(user.email), muted, muteUntil: muted ? mute.until : null, hidden: isHidden(user.email) };
  });
}

export function paginateAdminUsers(users, request = {}) {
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

export async function clerkIdFor(email) {
  for (const s of io.sockets.sockets.values()) {
    if (s.userEmail === email && s.clerkId) return s.clerkId;
  }
  const row = db.prepare("SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1").get(email);
  if (row?.clerk_id) return row.clerk_id;
  const list = await clerk.users.getUserList({ emailAddress: [email], limit: 1 });
  return list.data?.[0]?.id ?? null;
}
