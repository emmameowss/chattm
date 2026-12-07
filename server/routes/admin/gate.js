import { adminSecurity } from "../../context.js";
import { getRole } from "../../db/index.js";
import { parseCookies, isSameOriginRequest, renderPage, escapeHtml } from "../../lib/http.js";
import { getRequestUser } from "../../services/auth.js";
import { renderAdminNav } from "./helpers.js";

export async function adminGate(req, res, url) {
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/") || (url.pathname === "/stats" && url.searchParams.get("refresh") === "1")) {
    const sessionId = parseCookies(req).session;
    const user = getRequestUser(req);
    const role = user ? getRole(user.email) : "user";
    const reply = (status, data) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(data));
    };
    if (!user || !["mod", "admin", "owner"].includes(role)) {
      reply(403, { error: "forbidden" });
      return true;
    }
    if (req.method !== "GET" && req.method !== "HEAD" && !isSameOriginRequest(req)) {
      reply(403, { error: "same-origin request required" });
      return true;
    }
    req.pause();
    const security = await adminSecurity.check(sessionId, user);
    req.resume();
    if (url.pathname === "/admin/security/status" && req.method === "GET") {
      reply(security.error === "unavailable" ? 503 : 200, security);
      return true;
    }
    if (!security.allowed) {
      const pages = ["/admin", "/admin/users", "/admin/emoji", "/admin/customization", "/admin/logs", "/admin/reports"];
      if (req.method === "GET" && pages.includes(url.pathname)) {
        const html = await renderPage("admin/security.html", {
          ADMIN_NAV_LINKS: renderAdminNav(role, url.pathname),
          PAGE_TITLE: escapeHtml(({ "/admin": "overview", "/admin/users": "users", "/admin/emoji": "emoji", "/admin/customization": "customization", "/admin/logs": "logs", "/admin/reports": "reports" })[url.pathname]),
          WARNING: security.error === "setup_required"
            ? "two-factor authentication is required to access the admin panel. enable it on your Clerk account before returning."
            : "we couldn't confirm your account security. admin access is unavailable. please sign in again or try later.",
        });
        res.writeHead(403, { "content-type": "text/html", "cache-control": "no-store" });
        res.end(html);
      } else reply(403, { error: "admin_2fa_required" });
      return true;
    }
    res.setHeader("cache-control", "no-store");
  }
  return false;
}
