import { getRole } from "../../db/index.js";
import { readJsonRequest, sendJson } from "../../lib/http.js";
import { getRequestUser } from "../../services/auth.js";

export function requireAdminPage(req, res) {
  const user = getRequestUser(req)
  const role = user ? getRole(user.email) : "user"
  if (!user || !["admin", "owner"].includes(role)) {
    res.writeHead(302, { Location: '/' })
    res.end()
    return null;
  }
  return { user, role }
}

export function requireStaffPage(req, res) {
  const user = getRequestUser(req);
  const role = user ? getRole(user.email) : "user";
  if (!user || !["mod", "admin", "owner"].includes(role)) {
    res.writeHead(302, { Location: "/" });
    res.end();
    return null;
  }
  return { user, role };
}

export function renderAdminNav(role, activePath = "") {
  const items = [
    ["/admin", "layout-dashboard", "overview"],
    ["/admin/users", "users", "users"],
    ["/admin/emoji", "mood-smile", "emoji"],
    ["/admin/customization", "sparkles", "customization"],
    ["/admin/logs", "list-details", "logs"],
    ["/admin/reports", "flag", "reports"],
  ];
  const visibleItems = role === "mod" ? items.filter(([href]) => href === "/admin/reports") : items;
  return visibleItems.map(([href, icon, label]) => {
    const active = href === activePath;
    return `<a href="${href}"${active ? ' class="active" aria-current="page"' : ""}><i class="ti ti-${icon}" aria-hidden="true"></i>${label}</a>`;
  }).join("");
}

export async function adminAction(req, res, run) {
  let payload;
  try {
    payload = await readJsonRequest(req, 16 * 1024);
  } catch {
    sendJson(res, 400, { error: "invalid request" });
    return;
  }
  const sess = getRequestUser(req);
  if (!sess) {
    sendJson(res, 403, { error: "forbidden" });
    return;
  }
  try {
    sendJson(res, 200, { success: true, ...(await run(sess, payload)) });
  } catch (error) {
    if (error.expose) sendJson(res, error.statusCode, { error: error.message });
    else {
      console.error(`${req.url} failed:`, error);
      sendJson(res, 500, { error: "internal server error" });
    }
  }
}
