import { renderPage, escapeHtml } from "../../lib/http.js";
import { requireAdminPage, requireStaffPage, renderAdminNav } from "./helpers.js";

export async function handleAdminPageRoutes(req, res, url) {
  if (url.pathname === "/admin/customization" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true;
    const html = await renderPage("admin/customization.html", {});
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(html);
    return true;
  }

  if (url.pathname === "/admin/reports" && req.method === "GET") {
    const staff = requireStaffPage(req, res);
    if (!staff) return true;
    const html = await renderPage("admin/reports.html", {
      ADMIN_NAV_LINKS: renderAdminNav(staff.role, "/admin/reports"),
      STAFF_ROLE: escapeHtml(staff.role),
    });
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(html);
    return true;
  }

  if (url.pathname === "/admin" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true
    const html = await renderPage("admin/dashboard.html", {})
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
    return true
  }

  if (url.pathname === "/admin/users" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true
    const html = await renderPage("admin/users.html", {})
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
    return true
  }

  if (url.pathname === "/admin/emoji" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true
    const html = await renderPage("admin/emoji.html", {})
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
    return true
  }

  if (url.pathname === "/admin/logs" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true
    const html = await renderPage("admin/logs.html", {})
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" })
    res.end(html)
    return true
  }
  return false;
}
