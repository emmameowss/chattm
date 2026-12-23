import { addActionLog, getStoredUsername, getRole, db } from "../db/index.js";
import { normalizeEmail } from "../lib/validation.js";
import { getRequestUser } from "./auth.js";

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
  reorderchannels: { action: "channel.reorder", category: "content" },
  channelposting: { action: "channel.posting", category: "content" },
  channelslowmode: { action: "channel.slowmode", category: "content" },
  unpinmessage: { action: "message.unpin", category: "content" },
  endpoll: { action: "poll.end", category: "content" },
};

export function recordStaffAction(socket, command, { target = null, outcome = "success", details = {} } = {}) {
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

export function recordReportAction(user, role, action, target, outcome = "success", details = {}) {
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
  "/admin/verify": { action: "user.verify", category: "verification", targetField: "email", detailFields: ["reason"] },
  "/admin/unverify": { action: "user.unverify", category: "verification", targetField: "email" },
  "/admin/redverify": { action: "user.red_verify", category: "verification", targetField: "email", detailFields: ["reason"] },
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
  "/admin/user/2fa-exempt": {
    action: payload => typeof payload.exempt === "boolean"
      ? payload.exempt ? "user.2fa_exempt" : "user.2fa_required"
      : "user.2fa_exempt_change",
    category: "accounts", targetField: "email", detailFields: ["exempt"],
  },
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

export function attachActionAudit(req, res, url) {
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
