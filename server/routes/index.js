import { parseCookies, isSameOriginRequest, sendJson } from "../lib/http.js";
import { attachActionAudit } from "../services/audit.js";
import { mcpService, directMessages } from "../services/instances.js";
import { adminGate } from "./admin/gate.js";
import { handleAuthRoutes } from "./auth.js";
import { handleUploadRoutes } from "./upload.js";
import { handlePublicRoutes } from "./public.js";
import { handleAdminChatRoutes } from "./admin/chat.js";
import { handleReportRoutes } from "./reports.js";
import { handleAdminReportRoutes } from "./admin/reports.js";
import { handleAdminLogRoutes } from "./admin/logs.js";
import { handleAdminEmojiRoutes } from "./admin/emoji.js";
import { handleAdminUserRoutes } from "./admin/users.js";
import { handleAdminBadgeRoutes } from "./admin/badges.js";
import { handleAdminPageRoutes } from "./admin/pages.js";
import { handlePageRoutes } from "./pages.js";
import { handleStaticRoutes } from "./static.js";

const routeHandlers = [
  handleAuthRoutes,
  handleUploadRoutes,
  handlePublicRoutes,
  handleAdminChatRoutes,
  handleReportRoutes,
  handleAdminReportRoutes,
  handleAdminLogRoutes,
  handleAdminEmojiRoutes,
  handleAdminUserRoutes,
  handleAdminBadgeRoutes,
  handleAdminPageRoutes,
  handlePageRoutes,
  handleStaticRoutes,
];

export async function handleRequest(req, res) {
  if (res.headersSent || req.url.startsWith("/socket.io/")) return;
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline' https://clerk.chattm.app https://cdnjs.cloudflare.com https://challenges.cloudflare.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net data:; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https: wss: ws:; frame-src https:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if ((req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  const url = new URL(
    req.url,
    `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`,
  );
  attachActionAudit(req, res, url);
  if (mcpService.handles(url) && await mcpService.handleHttp(req, res, url)) return;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && parseCookies(req).session && !isSameOriginRequest(req)) {
    sendJson(res, 403, { error: "same-origin request required" });
    return;
  }
  // Run before any admin handler, including private report downloads.
  if (await adminGate(req, res, url)) return;
  const privateFileRoute = url.pathname === "/dm/upload" || url.pathname.startsWith("/dm/files/") ||
    /^\/admin\/reports\/\d+\/files\//.test(url.pathname);
  if (privateFileRoute && await directMessages.handleHttp(req, res, url)) return;
  if (req.method === "HEAD") req.method = "GET";

  for (const handleRoutes of routeHandlers) {
    if (await handleRoutes(req, res, url)) return;
  }

  if (!res.headersSent) sendJson(res, 404, { error: "not found" });
}
