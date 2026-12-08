import { readFile } from "fs/promises";
import { resolve } from "path";

export const types = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

// Trust the address supplied by Cloudflare at the edge; ignore client X-Forwarded-For values.
export function getClientIp(source) {
  const headers = source.headers || {};
  const cloudflareIp = headers["cf-connecting-ip"];
  if (typeof cloudflareIp === "string" && cloudflareIp.trim()) return cloudflareIp.trim();
  return source.socket?.remoteAddress || source.address || "unknown";
}

export function isSameOriginRequest(req) {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !req.headers.host) return false;
  const protocol = (req.headers["x-forwarded-proto"] || (req.socket?.encrypted ? "https" : "http"))
    .split(",")[0].trim();
  return origin === `${protocol}://${req.headers.host}`;
}

export function sessionCookie(id, req) {
  const secure =
    (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return `session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${
    secure ? "; Secure" : ""
  }`;
}

export function clearSessionCookie() {
  return "session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// read a standalone page from ../app/pages and substitute <!--TOKEN--> placeholders
export async function renderPage(file, replacements = {}) {
  let html = await readFile(resolve(process.cwd(), "../app/pages", file), "utf8");
  for (const [token, value] of Object.entries(replacements)) {
    html = html.split(`<!--${token}-->`).join(value);
  }
  return html.replace("<head>", '<head>\n<script src="/js/shared/desktop.js"></script>');
}

export async function readJsonRequest(req, maxBytes = 16 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      if (Buffer.byteLength(body) + chunk.length > maxBytes) {
        tooLarge = true;
        body = "";
        return;
      }
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      if (tooLarge) {
        const error = new Error("request body too large");
        error.statusCode = 413;
        rejectBody(error);
        return;
      }
      try {
        resolveBody(body ? JSON.parse(body) : {});
      } catch {
        const error = new Error("invalid JSON body");
        error.statusCode = 400;
        rejectBody(error);
      }
    });
    req.on("error", rejectBody);
  });
}

export function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}
