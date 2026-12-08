import { verifyToken } from "@clerk/backend";
import fetch from "node-fetch";
import { randomBytes } from "crypto";
import { appendFile } from "fs/promises";
import { verifyWebhook } from "@clerk/backend/webhooks";
import { clerkAuthorizedParties, clerk, io } from "../context.js";
import { setRole, getAvatar, setAvatar, saveSession, getStoredUsername, exportUserData, getRole, db, addActionLog, getProfileData, deleteUserData, deleteSession, deleteSessionsByClerkId, getHandle } from "../db/index.js";
import { dropRedColorIfIneligible } from "../lib/colors.js";
import { normalizeHandle, isValidHandle } from "../lib/handles.js";
import { getClientIp, sessionCookie, sendJson, readJsonRequest, clearSessionCookie, parseCookies } from "../lib/http.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { normalizeEmail } from "../lib/validation.js";
import { getRequestUser, clerkSessionCache } from "../services/auth.js";
import { privateChannels } from "../services/instances.js";
import { forEachUserSocket, emitAllUserLists } from "../services/presence.js";
import { syncClerkHandle, emitAuthorProfile, deleteBannerObject, refreshDmProfiles } from "../services/profiles.js";

export async function handleAuthRoutes(req, res, url) {
  // Clerk sign-in: the client signs in with clerk-js and POSTs the resulting
  // session JWT here. We verify it, resolve the user's primary email, and mint
  // one of our own SQLite sessions (same shape the app already expects).
  if (url.pathname === "/clerk-login" && req.method === "POST") {
    const ip = getClientIp(req);
    if (!checkRateLimit(ip, "clerk-login", 30, 60 * 60 * 1000)) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "too many attempts, try again later" }));
      return true;
    }
    let body = "";
    req.on("data", (d) => {
      body += d;
    });
    req.on("end", async () => {
      const fail = (code, error) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify({ error }));
      };
      try {
        const token = JSON.parse(body).token;
        if (!token) return fail(400, "missing token");

        // Verify the session JWT against Clerk's JWKS using our secret key.
        // We intentionally do NOT pass authorizedParties here: native (mobile)
        // session tokens have no `azp` claim, and @clerk/backend rejects a
        // missing azp when authorizedParties is set. We re-apply the CSRF
        // check ourselves below, but only for tokens that actually carry an
        // azp (i.e. browser origins) so native clients can still sign in.
        const claims = await verifyToken(token, {
          secretKey: process.env.CLERK_SECRET_KEY,
        });
        if (
          claims.azp &&
          clerkAuthorizedParties.length &&
          !clerkAuthorizedParties.includes(claims.azp)
        ) {
          return fail(401, "unauthorized origin");
        }

        // session tokens don't carry the email, so look the user up
        const user = await clerk.users.getUser(claims.sub);
        const primaryEmail = user.emailAddresses.find(
          (e) => e.id === user.primaryEmailAddressId,
        )?.emailAddress;
        if (!primaryEmail) return fail(400, "no email on Clerk account");

        const email = normalizeEmail(primaryEmail);
        const role = user.publicMetadata?.role ?? "user"
        setRole(email, role)
        if (user.username) syncClerkHandle(email, user.username)
        dropRedColorIfIneligible(email)

        // Clerk is the source of truth for profile pictures. Reconcile the
        // in-app avatar with the user's Clerk image on every sign-in.
        let clerkUser = user;
        try {
          const existingAvatar = getAvatar(email);
          const s3base = process.env.AWS_S3_PUBLIC_URL;
          // one-time migration: the user set a custom (S3) avatar before we
          // moved to Clerk and has no Clerk image yet → push it up to Clerk
          // once. Users with only the default avatar are never synced.
          if (
            !clerkUser.hasImage &&
            existingAvatar &&
            s3base &&
            existingAvatar.startsWith(`${s3base}/avatars/`)
          ) {
            const imgRes = await fetch(existingAvatar);
            if (imgRes.ok) {
              // Clerk uses the blob's content-type as the upload image type and
              // rejects anything non-image (S3 can hand back text/plain or an
              // empty type). Force a real image type from the file extension.
              const ext = new URL(existingAvatar).pathname
                .split(".")
                .pop()
                .toLowerCase();
              const mime =
                {
                  jpg: "image/jpeg",
                  jpeg: "image/jpeg",
                  png: "image/png",
                  gif: "image/gif",
                  webp: "image/webp",
                }[ext] || "image/jpeg";
              const bytes = await imgRes.arrayBuffer();
              const blob = new Blob([bytes], { type: mime });
              await clerk.users.updateUserProfileImage(clerkUser.id, {
                file: blob,
              });
              clerkUser = await clerk.users.getUser(clerkUser.id);
            }
          }
          // Clerk image → in-app avatar. If migration failed we keep the
          // existing avatar rather than dropping the user's picture.
          if (clerkUser.hasImage && getAvatar(email) !== clerkUser.imageUrl) {
            setAvatar(email, clerkUser.imageUrl);
            emitAuthorProfile(email);
          }
        } catch (e) {
          console.error("clerk avatar sync failed:", e);
        }

        await appendFile(
          "login.log",
          `${new Date().toISOString()}: ${email} signed in from ${ip}\n`,
        );
        const sessionid = randomBytes(32).toString("hex");
        saveSession(sessionid, {
          email,
          ip,
          clerkId: clerkUser.id,
          clerkSessionId: claims.sid ?? null,
          role,
          userAgent: String(req.headers["user-agent"] || "").slice(0, 512) || null,
        });
        res.writeHead(200, {
          "content-type": "application/json",
          "Set-Cookie": sessionCookie(sessionid, req),
        });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        console.error("clerk-login failed:", e);
        fail(401, "invalid or expired sign-in");
      }
    });
    return true;
  }

  if (url.pathname === "/me") {
    const s = getRequestUser(req);
    if (!s) {
      res.writeHead(401);
      res.end("{}");
      return true;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        username: getStoredUsername(s.email) ?? null,
      }),
    );
    return true;
  }

  if (url.pathname === "/me/export" && req.method === "GET") {
    const user = getRequestUser(req);
    if (!user) {
      sendJson(res, 401, { error: "sign in with an account to download your data" });
      return true;
    }
    if (!checkRateLimit(user.email, "data-export", 5, 60 * 60 * 1000)) {
      sendJson(res, 429, { error: "you can download your data 5 times an hour" });
      return true;
    }
    const data = { ...exportUserData(user.email), ...privateChannels.exportFor(user.email) };
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="chattm-data-${new Date().toISOString().slice(0, 10)}.json"`,
    });
    res.end(JSON.stringify(data, null, 2));
    return true;
  }

  if (url.pathname === "/me/delete" && req.method === "POST") {
    const user = getRequestUser(req);
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return true;
    }
    if (!user) {
      sendJson(res, 401, { error: "sign in again to delete your account" });
      return true;
    }
    const email = user.email;
    if (getRole(email) === "owner") {
      sendJson(res, 403, { error: "the owner account can't be deleted from settings" });
      return true;
    }
    if (!checkRateLimit(email, "account-delete", 5, 60 * 60 * 1000)) {
      sendJson(res, 429, { error: "too many attempts; try again later" });
      return true;
    }
    const currentName = getStoredUsername(email) || "";
    if (typeof payload.confirm !== "string" || payload.confirm.trim().toLowerCase() !== currentName.toLowerCase()) {
      sendJson(res, 400, { error: "type your username exactly to confirm" });
      return true;
    }
    try {
      let clerkId = user.clerkId || db.prepare("SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1").get(email)?.clerk_id;
      if (!clerkId) clerkId = (await clerk.users.getUserList({ emailAddress: [email], limit: 1 })).data?.[0]?.id;
      if (clerkId) await clerk.users.deleteUser(clerkId);
    } catch (error) {
      console.error("account deletion: clerk delete failed:", error);
      sendJson(res, 502, { error: "couldn't delete your sign-in account; nothing was changed. try again." });
      return true;
    }
    privateChannels.removeEverywhere(email);
    try {
      addActionLog({
        actorEmail: email,
        actorUsername: currentName,
        actorRole: getRole(email),
        action: "user.self_delete",
        category: "accounts",
        target: email,
        outcome: "success",
        details: { source: "settings" },
      });
    } catch (error) {
      console.error("failed to record account deletion:", error);
    }
    const bannerKey = getProfileData(email).bannerKey;
    deleteUserData(email);
    deleteBannerObject(bannerKey);
    forEachUserSocket(email, s => {
      s.emit("kicked", "your account was deleted");
      s.skipLeaveMessage = true;
      s.disconnect();
    });
    emitAllUserLists();
    refreshDmProfiles();
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "Set-Cookie": clearSessionCookie(),
    });
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (url.pathname === "/signout") {
    const sessionId = parseCookies(req).session;
    if (sessionId) {
      deleteSession(sessionId);
    }
    // ?signedout=1 tells the login page to also end the Clerk session so the
    // user isn't silently re-signed-in on the next visit
    res.writeHead(302, {
      Location: "/?signedout=1",
      "Set-Cookie": clearSessionCookie(),
    });
    res.end();
    return true;
  }

  if (url.pathname === "/clerk-webhook" && req.method === "POST") {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", async () => {
      try {
        const rawBody = Buffer.concat(chunks);

        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        const fetchRequest = new Request(`http://internal${req.url}`, {
          method: "POST",
          headers,
          body: rawBody,
        });

        const event = await verifyWebhook(fetchRequest, {
          signingSecret: process.env.CLERK_WEBHOOK_SIGNING_SECRET,
        });

        if (
          event.type === "session.revoked" ||
          event.type === "session.ended" ||
          event.type === "session.removed"
        ) {
          const clerkSessionId = event.data.id;
          deleteSessionsByClerkId(clerkSessionId);
          for (const [, s] of io.sockets.sockets) {
            if (s.clerkSessionId === clerkSessionId) {
              s.emit("kicked", "your session was ended");
              s.skipLeaveMessage = true;
              s.disconnect();
            }
          }
          clerkSessionCache.set(clerkSessionId, { active: false, checkedAt: Date.now() });
        }

        if (event.type === "user.updated") {
          const primary = event.data.email_addresses?.find((e) => e.id === event.data.primary_email_address_id)?.email_address;
          const email = primary ? normalizeEmail(primary) : null;
          const handle = normalizeHandle(event.data.username ?? "");
          if (email && isValidHandle(handle) && handle !== getHandle(email)) {
            syncClerkHandle(email, handle, { changedAt: Date.now() });
          }
        }

        res.writeHead(200);
        res.end("ok");
      } catch (e) {
        console.error("clerk webhook error:", e);
        res.writeHead(400);
        res.end("invalid signature");
      }
    });
    return true;
  }
  return false;
}
