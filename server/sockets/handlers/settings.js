import { randomBytes } from "crypto";
import { backgroundPresetIds, clerk, io } from "../../context.js";
import { getSession, dismissVerificationNotification, getUserSettings, setUserSettings, setKeywords, getPreferences, setPreferences, getBackgroundSettings, setBackground, setBackgroundStrength, setSavedBackgrounds, listMcpConnections, setMcpConnectionRevoked, getUserAgentByClerkSession, db } from "../../db/index.js";
import { validateBackground, validateBackgroundStrength, validateCustomBackground } from "../../lib/profile.js";
import { checkRateLimit } from "../../lib/rate-limit.js";
import { PREFERENCE_CHECKS } from "../../lib/validation.js";
import { clerkSessionCache } from "../../services/auth.js";
import { getActiveClerkSessions } from "../../services/clerk.js";
import { emitToUser, forEachUserSocket } from "../../services/presence.js";

function appLabel(sessionId) {
  let userAgent = getUserAgentByClerkSession(sessionId);
  if (!userAgent) {
    for (const s of io.sockets.sockets.values()) {
      if (s.clerkSessionId === sessionId) { userAgent = s.handshake.headers["user-agent"]; break; }
    }
  }
  if (userAgent?.includes("chattm-ios/")) return "chat™ iOS";
  if (!userAgent?.includes("chattm-desktop/")) return null;
  if (userAgent.includes("Windows")) return "chat™ windows";
  if (userAgent.includes("Mac OS X")) return "chat™ macOS";
  if (userAgent.includes("Linux")) return "chat™ linux";
  return "chat™ desktop";
}

export function attachSettingsHandlers(socket, ackHandler, accountError) {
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
        browser: appLabel(s.id) || [s.latestActivity?.browserName, s.latestActivity?.browserVersion].filter(Boolean).join(" ") || null,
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
}
