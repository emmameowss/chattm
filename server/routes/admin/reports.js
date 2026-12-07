import { getRole, getOpenReportCount, getReportStats, getReports, getReportById, getStoredUsername, addReportNote, updateReportStatus, deleteReport } from "../../db/index.js";
import { sendJson, readJsonRequest } from "../../lib/http.js";
import { checkRateLimit } from "../../lib/rate-limit.js";
import { normalizeEmail } from "../../lib/validation.js";
import { recordReportAction } from "../../services/audit.js";
import { getRequestUser } from "../../services/auth.js";
import { directMessages } from "../../services/instances.js";

export async function handleAdminReportRoutes(req, res, url) {
  if (url.pathname === "/admin/reports/count" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      sendJson(res, 403, { error: "forbidden" });
      return true;
    }
    sendJson(res, 200, { count: getOpenReportCount() });
    return true;
  }

  if (url.pathname === "/admin/reports/stats" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["admin", "owner"].includes(role)) {
      sendJson(res, 403, { error: "forbidden" });
      return true;
    }
    sendJson(res, 200, getReportStats());
    return true;
  }

  if (url.pathname === "/admin/reports/data" && req.method === "GET") {
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      sendJson(res, 403, { error: "forbidden" });
      return true;
    }
    const status = url.searchParams.get("status") || "open";
    if (!["open", "resolved", "dismissed", "all"].includes(status)) {
      sendJson(res, 400, { error: "invalid report status" });
      return true;
    }
    const pageValue = Number(url.searchParams.get("page") || 1);
    if (!Number.isSafeInteger(pageValue) || pageValue < 1) {
      sendJson(res, 400, { error: "invalid page" });
      return true;
    }
    const result = getReports({
      page: Math.min(1_000_000, pageValue),
      pageSize: 50,
      status,
      search: url.searchParams.get("search") || "",
    });
    sendJson(res, 200, result);
    return true;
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
      return true;
    }
    if (!Number.isSafeInteger(reportId) || reportId < 1) {
      if (mutationAction) recordReportAction(user, role, mutationAction, `report #${reportId}`, "failed", { failure: "invalid report ID" });
      sendJson(res, 400, { error: "invalid report ID" });
      return true;
    }

    if (req.method === "GET" && !action) {
      const report = getReportById(reportId);
      if (!report) sendJson(res, 404, { error: "report not found" });
      else sendJson(res, 200, { report: directMessages.staffReport(report) });
      return true;
    }

    if (req.method === "POST" && action === "note") {
      try {
        const payload = await readJsonRequest(req, 8 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: "invalid note request" });
          sendJson(res, 400, { error: "invalid note request" });
          return true;
        }
        const note = typeof payload.note === "string" ? payload.note.trim() : "";
        if (!note || note.length > 1000) {
          recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: "invalid note length" });
          sendJson(res, 400, { error: "internal note must be between 1 and 1000 characters" });
          return true;
        }
        const report = getReportById(reportId);
        if (!report) {
          recordReportAction(user, role, "report.note", `report #${reportId}`, "failed", { reportId, failure: "report not found" });
          sendJson(res, 404, { error: "report not found" });
          return true;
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
      return true;
    }

    if (req.method === "POST" && action === "status") {
      try {
        const payload = await readJsonRequest(req, 8 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, failure: "invalid status request" });
          sendJson(res, 400, { error: "invalid status request" });
          return true;
        }
        if (!["open", "resolved", "dismissed"].includes(payload.status)) {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, failure: "invalid report status" });
          sendJson(res, 400, { error: "invalid report status" });
          return true;
        }
        const report = getReportById(reportId);
        if (!report) {
          recordReportAction(user, role, "report.status_change", `report #${reportId}`, "failed", { reportId, status: payload.status, failure: "report not found" });
          sendJson(res, 404, { error: "report not found" });
          return true;
        }
        if (report.status === payload.status) {
          sendJson(res, 200, { success: true, report });
          return true;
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
      return true;
    }

    if (req.method === "DELETE" && !action) {
      if (!["admin", "owner"].includes(role)) {
        recordReportAction(user, role, "report.delete", `report #${reportId}`, "denied", { reportId, failure: "only admins and owners can delete reports" });
        sendJson(res, 403, { error: "only admins and owners can permanently delete reports" });
        return true;
      }
      const report = deleteReport(reportId);
      if (!report) {
        recordReportAction(user, role, "report.delete", `report #${reportId}`, "failed", { reportId, failure: "report not found" });
        sendJson(res, 404, { error: "report not found" });
        return true;
      }
      recordReportAction(user, role, "report.delete", report.targetUsername || report.targetEmail || `report #${reportId}`, "success", { reportId, targetType: report.targetType, previousStatus: report.status });
      sendJson(res, 200, { success: true });
      return true;
    }

    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  return false;
}
