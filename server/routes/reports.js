import { io } from "../context.js";
import { getStoredUsername, getMessageById, getEmailByHandle, hasOpenReport, createReport, getRole } from "../db/index.js";
import { normalizeHandle, isValidHandle } from "../lib/handles.js";
import { sendJson, readJsonRequest, getClientIp } from "../lib/http.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { normalizeEmail } from "../lib/validation.js";
import { getRequestUser, isClerkSessionActive } from "../services/auth.js";
import { directMessages, privateChannels } from "../services/instances.js";

export async function handleReportRoutes(req, res, url) {
  if (url.pathname === "/reports" && req.method === "POST") {
    const user = getRequestUser(req);
    if (!user) {
      sendJson(res, 401, { error: "sign in to submit a report" });
      return true;
    }

    try {
      const payload = await readJsonRequest(req, 12 * 1024);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        sendJson(res, 400, { error: "invalid report request" });
        return true;
      }
      const allowedReasons = new Set(["spam", "harassment", "hateful_abusive", "inappropriate", "threats", "other"]);
      const reason = typeof payload.reason === "string" ? payload.reason : "";
      const note = typeof payload.note === "string" ? payload.note.trim() : "";
      if (!allowedReasons.has(reason)) {
        sendJson(res, 400, { error: "choose a valid report reason" });
        return true;
      }
      if (payload.note !== undefined && typeof payload.note !== "string") {
        sendJson(res, 400, { error: "report note must be text" });
        return true;
      }
      if (note.length > 500) {
        sendJson(res, 400, { error: "report note must be 500 characters or fewer" });
        return true;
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
        return true;
      }

      let targetKey;
      let targetEmail = null;
      let targetUsername = null;
      let snapshot;
      if (targetType === "dm_message") {
        if (user.clerkSessionId && !await isClerkSessionActive(user.clerkSessionId)) {
          sendJson(res, 401, { error: "session expired" });
          return true;
        }
        const evidence = directMessages.reportEvidence(user, payload.dmMessageId);
        ({ targetKey, targetEmail, targetUsername, snapshot } = evidence);
      } else if (targetType === "private_message") {
        if (user.clerkSessionId && !await isClerkSessionActive(user.clerkSessionId)) {
          sendJson(res, 401, { error: "session expired" });
          return true;
        }
        const evidence = privateChannels.reportEvidence(user, payload.privateMessageId);
        ({ targetKey, targetEmail, targetUsername, snapshot } = evidence);
      } else if (targetType === "message") {
        const messageId = payload.messageId.trim();
        if (!messageId || messageId.length > 80) {
          sendJson(res, 400, { error: "invalid message" });
          return true;
        }
        const message = getMessageById(messageId);
        if (!message || message.system || !message.ownerEmail) {
          sendJson(res, 404, { error: "message not found" });
          return true;
        }
        targetEmail = normalizeEmail(message.ownerEmail);
        if (targetEmail === reporterEmail) {
          sendJson(res, 400, { error: "you cannot report your own message" });
          return true;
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
          return true;
        }
        targetEmail = normalizeEmail(getEmailByHandle(requestedUsername));
        if (!targetEmail) {
          sendJson(res, 404, { error: "account not found" });
          return true;
        }
        if (targetEmail === reporterEmail) {
          sendJson(res, 400, { error: "you cannot report your own account" });
          return true;
        }
        targetUsername = targetUsername || getStoredUsername(targetEmail) || requestedUsername;
        targetKey = targetEmail;
        snapshot = { username: targetUsername, email: targetEmail };
      }

      const clientIp = getClientIp(req);
      if (!checkRateLimit(reporterEmail, "report-submit-user", 5, 10 * 60 * 1000) ||
          !checkRateLimit(clientIp, "report-submit-ip", 20, 10 * 60 * 1000)) {
        sendJson(res, 429, { error: "too many reports, try again later" });
        return true;
      }
      if (hasOpenReport(reporterEmail, targetType, targetKey)) {
        sendJson(res, 409, { error: "you already have an open report for this target" });
        return true;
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
    return true;
  }
  return false;
}
