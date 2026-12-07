import { randomUUID } from "crypto";
import { io } from "../../context.js";
import { getRole, setSetting, channelExists, db, clearMessages } from "../../db/index.js";
import { readJsonRequest, sendJson } from "../../lib/http.js";
import { getRequestUser } from "../../services/auth.js";
import { statsDisabled, setStatsDisabled, chatMuted, setChatMuted } from "../../services/chat-state.js";
import { MAX_MAINTENANCE_MINUTES, maintenance, reason, disableMaintenance, updateMaintenanceReason, enableMaintenance, maintenanceState } from "../../services/maintenance.js";
import { roomOf } from "../../services/presence.js";

export async function handleAdminChatRoutes(req, res, url) {
  if (url.pathname === "/admin/announcement" && req.method === "POST") {
    let payload;
    try { payload = await readJsonRequest(req, 8 * 1024); }
    catch (error) { sendJson(res, error.statusCode || 400, { success: false, error: "invalid request" }); return true; }
    const sess = getRequestUser(req);
    if (!sess || !["admin", "owner"].includes(getRole(sess.email))) {
      sendJson(res, 403, { success: false, error: "forbidden" });
      return true;
    }
    if (payload.enabled === false) {
      setSetting("site_announcement", JSON.stringify({ enabled: false }));
      sendJson(res, 200, { success: true, enabled: false });
      return true;
    }
    const message = typeof payload.message === "string" ? payload.message.trim().slice(0, 240) : "";
    const types = ["info", "success", "warning", "urgent"];
    const colors = ["pink", "blue", "green", "yellow", "red", "purple"];
    if (!message || !types.includes(payload.type) || !colors.includes(payload.color) || typeof payload.hideable !== "boolean") {
      sendJson(res, 400, { success: false, error: "enter a message and choose valid banner options" });
      return true;
    }
    const announcement = { enabled: true, message, type: payload.type, color: payload.color, hideable: payload.hideable, id: randomUUID() };
    setSetting("site_announcement", JSON.stringify(announcement));
    req.actionAuditDetails = { type: announcement.type, color: announcement.color, hideable: announcement.hideable };
    sendJson(res, 200, { success: true, announcement });
    return true;
  }

  if (url.pathname === "/admin/stats-visibility" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return true;
    }
    const sess = getRequestUser(req);
    if (!sess || getRole(sess.email) !== "owner") {
      sendJson(res, 403, { error: "forbidden" });
      return true;
    }
    if (typeof payload.disabled !== "boolean") {
      sendJson(res, 400, { error: "disabled state required" });
      return true;
    }
    req.actionAuditDetails = { previousDisabled: statsDisabled };
    setStatsDisabled(payload.disabled);
    setSetting("stats_disabled", statsDisabled ? "1" : "0");
    io.emit("statsVisibility", statsDisabled);
    sendJson(res, 200, { success: true, disabled: statsDisabled });
    return true;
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
        setChatMuted(requestedMuted)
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
    return true
  }

  if (url.pathname === "/admin/maintenance" && req.method === "POST") {
    let payload
    try {
      payload = await readJsonRequest(req, 4 * 1024)
    } catch (e) {
      sendJson(res, e.statusCode || 400, { error: 'invalid request' })
      return true
    }
    const sess = getRequestUser(req)
    if (!sess || getRole(sess.email) !== "owner") {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    const reasonText = typeof payload?.reason === 'string' ? payload.reason.trim().slice(0, 500) : ''
    const minutes = payload?.minutes == null ? 0 : Number(payload.minutes)
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_MAINTENANCE_MINUTES) {
      sendJson(res, 400, { error: 'invalid duration' })
      return true
    }
    if (payload?.edit === true && (!maintenance || !reasonText)) {
      sendJson(res, 409, { error: maintenance ? 'reason required' : 'maintenance is off' })
      return true
    }

    req.actionAuditDetails = { previouslyEnabled: maintenance, previousReason: reason || null }
    if (!reasonText) disableMaintenance()
    else if (payload?.edit === true) updateMaintenanceReason(reasonText)
    else enableMaintenance(reasonText, minutes ? Date.now() + minutes * 60 * 1000 : null)

    sendJson(res, 200, { success: true, ...maintenanceState() })
    return true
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
    return true
  }
  return false;
}
