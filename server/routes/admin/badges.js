import { listBadgeCatalog } from "../../db/index.js";
import { sendJson } from "../../lib/http.js";
import { PICKED_BADGE_LIMIT, addCatalogEntry, updateCatalogEntry, deleteCatalogEntry } from "../../services/badges.js";
import { requireAdminPage, adminAction } from "./helpers.js";

export async function handleAdminBadgeRoutes(req, res, url) {
  if (url.pathname === "/admin/badges/catalog" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true;
    sendJson(res, 200, { catalog: listBadgeCatalog(), pickLimit: PICKED_BADGE_LIMIT });
    return true;
  }

  if (url.pathname === "/admin/badges/catalog/add" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => addCatalogEntry(sess.email, payload));
    return true;
  }

  if (url.pathname === "/admin/badges/catalog/update" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = updateCatalogEntry(sess.email, payload.id, payload);
      req.actionAuditDetails = { previousLabel: result.previous.label };
      return result;
    });
    return true;
  }

  if (url.pathname === "/admin/badges/catalog/delete" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = deleteCatalogEntry(sess.email, payload.id);
      req.actionAuditTarget = result.badge.label;
      req.actionAuditDetails = { label: result.badge.label, removedFrom: result.removedFrom };
      return result;
    });
    return true;
  }
  return false;
}
