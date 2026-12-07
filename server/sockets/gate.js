import { getSession, deleteSession, isBanned, getBanReason, isIpBanned, getRole } from "../db/index.js";
import { getClientIp, parseCookies } from "../lib/http.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { isClerkSessionActive } from "../services/auth.js";
import { maintenance, canBypassMaintenance } from "../services/maintenance.js";

export async function socketGate(socket, next) {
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
}
