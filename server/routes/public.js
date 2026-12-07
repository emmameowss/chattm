import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { PORT, s3 } from "../context.js";
import { getSetting, getRole, getDbStats, getActivityStats, listChannels, getAllHistory } from "../db/index.js";
import { sendJson, getClientIp } from "../lib/http.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { getRequestUser } from "../services/auth.js";
import { statsDisabled } from "../services/chat-state.js";
import { maintenanceState } from "../services/maintenance.js";
import { onlineUserCount } from "../services/presence.js";
import { getVersionStatus } from "../services/version.js";

let statsCache = null;

let statsCacheTime = 0;

let statsFetchPromise = null;

let messagesCache = null;

export async function handlePublicRoutes(req, res, url) {
  if (url.pathname === "/announcement" && req.method === "GET") {
    let announcement = {};
    try { announcement = JSON.parse(getSetting("site_announcement") || "{}"); } catch {}
    sendJson(res, 200, announcement && announcement.enabled ? announcement : { enabled: false });
    return true;
  }

  if (url.pathname === "/maintenance") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(maintenanceState()),
    );
    return true;
  }

  if (url.pathname === "/config") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ port: PORT }));
    return true;
  }

  if (url.pathname === "/stats") {
    const statsUser = getRequestUser(req);
    const statsRole = statsUser ? getRole(statsUser.email) : "user";
    const forceRefresh = url.searchParams.get("refresh") === "1";
    if (!statsUser || (forceRefresh && !["admin", "owner"].includes(statsRole))) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return true;
    }
    if (statsDisabled && !["mod", "admin", "owner"].includes(statsRole)) {
      sendJson(res, 200, { disabled: true });
      return true;
    }
    if (forceRefresh) {
      if (!checkRateLimit(statsUser.email, "admin-stats-refresh", 6, 60 * 1000)) {
        res.writeHead(429, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "rate limited" }));
        return true;
      }
      statsCacheTime = 0;
    }
    if (!statsCache || Date.now() - statsCacheTime > 10 * 60 * 1000) {
      // share a single in-flight promise among concurrent cold-cache requests
      if (!statsFetchPromise) {
        statsFetchPromise = (async () => {
          const db = getDbStats();
          let totalSize = 0,
            uploads = 0;
          let token;
          do {
            const r = await s3.send(
              new ListObjectsV2Command({
                Bucket: process.env.AWS_S3_BUCKET,
                ContinuationToken: token,
              }),
            );
            for (const obj of r.Contents ?? []) {
              totalSize += obj.Size;
              if (obj.Key.startsWith("uploads/")) uploads++;
            }
            token = r.IsTruncated ? r.NextContinuationToken : null;
          } while (token);
          // only cache on full success
          statsCache = {
            users: db.users,
            messages: db.messages,
            emoji: db.emoji,
            totalSize,
            uploads,
            updatedAt: new Date().toISOString(),
          };
          statsCacheTime = Date.now();
          return statsCache;
        })()
          .catch((e) => {
            console.error("stats fetch failed:", e.message);
            return statsCache; // return stale cache or null on first failure
          })
          .finally(() => {
            statsFetchPromise = null;
          });
      }
      await statsFetchPromise;
    }
    if (!statsCache) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "stats unavailable" }));
      return true;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify({ ...statsCache, ...getDbStats(), ...getActivityStats(Date.now() - 15 * 86400000), disabled: statsDisabled }));
    return true;
  }

  if (url.pathname === "/online" && req.method === "GET") {
    if (!checkRateLimit(getClientIp(req), "online", 30, 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return true;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify({ count: onlineUserCount() }));
    return true;
  }

  if (url.pathname === "/version") {
    const versionIp = getClientIp(req);
    if (!checkRateLimit(versionIp, "version", 30, 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return true;
    }
    const versionUser = getRequestUser(req);
    const versionRole = versionUser ? getRole(versionUser.email) : "user";
    const forceRefresh =
      url.searchParams.get("refresh") === "1" &&
      ["admin", "owner"].includes(versionRole);
    const vStatus = await getVersionStatus(forceRefresh);
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(vStatus));
    return true;
  }

  if (url.pathname === "/channels") {
    res.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'no-store'
    });
    const channels = listChannels()
    res.end(JSON.stringify({channels}))
    return true;
  }

  if (url.pathname === "/messages") {
    if (!getRequestUser(req)) {
      sendJson(res, 401, { error: "sign in required" });
      return true;
    }
    const messagesIp = getClientIp(req);
    if (!checkRateLimit(messagesIp, "messages", 10, 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "rate limited" }));
      return true;
    }
    const now2 = Date.now();
    if (!messagesCache || now2 - messagesCache.at > 5000) {
      const all = getAllHistory()
        .filter((m) => !m.system)
        .map(
          ({
            ownerEmail,
            isToken,
            system,
            mentions,
            verified,
            ...m
          }) => m,
        );
      messagesCache = { at: now2, body: JSON.stringify({ messages: all }) };
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "private, no-store" });
    res.end(messagesCache.body);
    return true;
  }
  return false;
}
