import { clerk } from "../context.js";
import { getSession, getRole, isVerified, isRedVerified, getStoredUsername, getHandle, getAvatar, getProfileData, getColor, isIpBanned } from "../db/index.js";
import { parseCookies } from "../lib/http.js";
import { shownBadges } from "./profiles.js";

// Resolve a current Clerk-backed cookie session.
export function getRequestUser(req) {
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

export function getClerkKey(req) {
  return (
    (isDevRequest(req) ? process.env.CLERK_PUBLISHABLE_KEY_DEV : null) ||
    process.env.CLERK_PUBLISHABLE_KEY
  )
}

// Clerk is the source of truth for session lifetime. Our SQLite session lives
// independently, so a Clerk session that expires (or is revoked) would leave
// the chat session valid forever. Reconcile by checking the Clerk session's
// status; cache results briefly so reconnect storms don't hammer the API.
export const clerkSessionCache = new Map(); // sid -> { active, checkedAt }

export const CLERK_SESSION_TTL = 60 * 1000;

export async function isClerkSessionActive(sid) {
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

export function userIdentity(email) {
  const badges = shownBadges(email, { owner: getRole(email) === "owner", verified: isVerified(email), redVerified: isRedVerified(email) });
  return { username: getStoredUsername(email) || "deleted user", handle: getHandle(email), avatar: getAvatar(email) || null,
    avatarRing: getProfileData(email).avatarRing, color: getColor(email) || null, verified: badges.verified, redVerified: badges.redVerified, isToken: badges.isOwner };
}

export function sessionAllowed(user) {
  return !isIpBanned(user.ip) && (!user.clerkSessionId || clerkSessionCache.get(user.clerkSessionId)?.active !== false);
}
