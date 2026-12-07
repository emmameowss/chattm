import { readFile } from "fs/promises";
import { resolve } from "path";
import { deleteSession, isBanned, getBanReason, getRole, getBackgroundSettings } from "../db/index.js";
import { parseCookies, renderPage, escapeHtml, clearSessionCookie } from "../lib/http.js";
import { getRequestUser, getClerkKey } from "../services/auth.js";
import { maintenance, canBypassMaintenance, reason } from "../services/maintenance.js";

export async function handlePageRoutes(req, res, url) {
  if (url.pathname === "/privacy") {
    const content = await readFile(resolve(process.cwd(), "../app/pages/privacy.html")); // privacy.html is not included in this repo or project in general as it's mostly ai generated so it's not fair to include it in both this project or time stats
    res.writeHead(200, { "content-type": "text/html" });
    res.end(content);
    return true;
  }

  if (url.pathname === "/terms") {
    const content = await readFile(resolve(process.cwd(), "../app/pages/terms.html"));
    res.writeHead(200, { "content-type": "text/html" });
    res.end(content);
    return true;
  }

  if (url.pathname === "/download") {
    if (String(req.headers["user-agent"] || "").includes("chattm-desktop/")) {
      res.writeHead(302, { Location: "/" });
      res.end();
      return true;
    }
    const html = await renderPage("download.html");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(html);
    return true;
  }

  // kicked landing page: clears the session (and cookie) and shows the reason
  if (url.pathname === "/kicked") {
    const sessionId = parseCookies(req).session;
    if (sessionId) deleteSession(sessionId);
    const kickReason = url.searchParams.get("reason") || "no reason given";
    const html = await renderPage("kicked.html", {
      REASON: escapeHtml(kickReason),
    });
    res.writeHead(200, {
      "content-type": "text/html",
      "Set-Cookie": clearSessionCookie(),
    });
    res.end(html);
    return true;
  }

  // server-side routing for the root page: pick login / ban / maintenance / chat
  // based on the cookie session, mirroring the socket auth middleware
  if (req.method === "GET" && url.pathname === "/") {
    const user = getRequestUser(req);

    if (!user) {
      const html = await renderPage("login.html", {
        CLERK_KEY: getClerkKey(req)
      });
      const headers = { "content-type": "text/html", "cache-control": "no-store" };
      if (parseCookies(req).session) headers["Set-Cookie"] = clearSessionCookie();
      res.writeHead(200, headers);
      res.end(html);
      return true;
    }

    if (isBanned(user.email)) {
      const html = await renderPage("ban.html", {
        REASON: escapeHtml(getBanReason(user.email) || "no reason given"),
      });
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(html);
      return true;
    }

    if (maintenance && !canBypassMaintenance(getRole(user.email))) {
      const html = await renderPage("maintenance.html", {
        REASON: reason ? `<p>${escapeHtml(reason)}</p>` : "",
      });
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(html);
      return true;
    }
    // authenticated, not banned, not in maintenance → fall through to index.html
    const { background, strength } = getBackgroundSettings(user.email);
    const html = await renderPage("index.html", {
      CLERK_KEY: getClerkKey(req),
      SITE_BACKGROUND: `<script>window.INITIAL_BACKGROUND = ${JSON.stringify({ background, strength }).replace(/</g, "\\u003c")}</script>`,
    });
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(html);
    return true;
  }
  return false;
}
