import formidable from "formidable";
import { randomUUID } from "crypto";
import { readFile, unlink } from "fs/promises";
import { extname } from "path";
import { ListObjectsV2Command, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { s3, io } from "../../context.js";
import { getCustomEmoji, getRole, addCustomEmoji, removeCustomEmoji } from "../../db/index.js";
import { readJsonRequest, sendJson } from "../../lib/http.js";
import { imageTypeOf } from "../../lib/profile.js";
import { checkRateLimit } from "../../lib/rate-limit.js";
import { getRequestUser } from "../../services/auth.js";
import { withEmojiMutation, emojiStorageKey, syncEmojisFromS3 } from "../../services/emoji.js";
import { requireAdminPage } from "./helpers.js";

export async function handleAdminEmojiRoutes(req, res, url) {
  if (url.pathname === "/admin/emoji/list" && req.method === "GET") {
    if (!requireAdminPage(req, res)) return true

    const emojis = getCustomEmoji()
    const uploadedAt = new Map()
    if (process.env.AWS_S3_BUCKET) {
      try {
        let continuationToken
        do {
          const result = await s3.send(new ListObjectsV2Command({
            Bucket: process.env.AWS_S3_BUCKET,
            Prefix: "emojis/",
            ContinuationToken: continuationToken,
          }))
          for (const object of result.Contents ?? []) {
            const filename = object.Key.split("/").pop()
            if (!filename || !object.LastModified) continue
            const ext = extname(filename)
            const shortcode = `:${filename.slice(0, ext ? -ext.length : undefined)}:`
            uploadedAt.set(shortcode, object.LastModified.toISOString())
          }
          continuationToken = result.IsTruncated ? result.NextContinuationToken : null
        } while (continuationToken)
      } catch (error) {
        console.error("failed to fetch emoji upload dates:", error)
      }
    }
    const emojiList = Object.entries(emojis)
      .map(([shortcode, url]) => ({shortcode, url, uploadedAt: uploadedAt.get(shortcode) ?? null}))
      .sort((a,b) => a.shortcode.localeCompare(b.shortcode))

    res.writeHead(200, {'content-type': 'application/json'})
    res.end(JSON.stringify({emojis: emojiList}))
    return true
  }

  if (["/admin/emoji/add", "/admin/emoji/replace"].includes(url.pathname) && req.method === "POST") {
    const user = getRequestUser(req);
    const send = (status, data) => {
      res.writeHead(status, {"content-type": "application/json"});
      res.end(JSON.stringify(data));
    };
    if (!user || !["admin", "owner"].includes(getRole(user.email))) {
      send(403, {success: false, error: "forbidden"});
      return true;
    }
    if (!process.env.AWS_S3_BUCKET || !process.env.AWS_S3_PUBLIC_URL) {
      send(503, {success: false, error: "emoji storage is not configured"});
      return true;
    }
    if (!checkRateLimit(user.email, "admin-emoji-upload", 30, 60 * 60 * 1000)) {
      send(429, {success: false, error: "too many emoji uploads, try again later"});
      return true;
    }
    const replacing = url.pathname === "/admin/emoji/replace";
    const maxFileSize = 2 * 1024 * 1024;
    const form = formidable({maxFiles: 1, maxFileSize, maxTotalFileSize: maxFileSize,
      maxFields: 1, maxFieldsSize: 1024, allowEmptyFiles: false, minFileSize: 1});
    const tempFiles = new Set();
    form.on("fileBegin", (_name, file) => tempFiles.add(file.filepath));
    form.parse(req, async (err, fields, files) => {
      try {
        if (err) {
          send(400, {success: false, error: "upload one image up to 2 MB"});
          return;
        }
        const file = files.file?.[0];
        const input = fields.shortcode?.[0];
        req.actionAuditPayload = {
          shortcode: typeof input === "string" ? input.trim().slice(0, 80) : "",
        };
        if (!file || Object.values(files).flat().length !== 1 || typeof input !== "string") {
          send(400, {success: false, error: "an image and shortcode are required"});
          return;
        }
        const name = replacing ? input : input.trim().toLowerCase();
        const shortcode = ":" + name + ":";
        if (!replacing && !/^[a-z0-9_]{1,32}$/.test(name)) {
          send(400, {success: false, error: "use 1–32 lowercase letters, numbers, or underscores"});
          return;
        }
        const body = await readFile(file.filepath);
        const type = imageTypeOf(body);
        if (!type || body.length > maxFileSize || file.mimetype !== type.mime) {
          send(400, {success: false, error: "upload a PNG, GIF, WebP, or JPEG image up to 2 MB"});
          return;
        }
        await withEmojiMutation(async () => {
          // Check again after upload parsing and while holding the mutation queue.
          const currentUser = getRequestUser(req);
          if (!currentUser || !["admin", "owner"].includes(getRole(currentUser.email))) {
            send(403, {success: false, error: "forbidden"});
            return;
          }
          const existing = getCustomEmoji();
          const currentUrl = Object.hasOwn(existing, shortcode) ? existing[shortcode] : null;
          if (replacing ? !currentUrl : !!currentUrl) {
            send(replacing ? 404 : 409, {success: false,
              error: replacing ? "emoji not found" : "that shortcode is already in use"});
            return;
          }
          const key = replacing ? emojiStorageKey(currentUrl) : "emojis/" + name + type.ext;
          await s3.send(new PutObjectCommand({
            Bucket: process.env.AWS_S3_BUCKET, Key: key, Body: body,
            ContentType: type.mime, CacheControl: "no-cache",
          }));
          const publicUrl = process.env.AWS_S3_PUBLIC_URL.replace(/\/+$/, "") + "/" + key + "?v=" + randomUUID();
          addCustomEmoji(shortcode, publicUrl);
          io.emit("emojiUpdate", getCustomEmoji());
          send(200, {success: true, emoji: {shortcode, url: publicUrl}});
        });
      } catch (e) {
        console.error("emoji upload failed:", e);
        if (!res.writableEnded) send(500, {success: false, error: "failed to save emoji"});
      } finally {
        await Promise.allSettled([...tempFiles].map(path => unlink(path)));
      }
    });
    return true;
  }

  if (url.pathname === "/admin/emoji/delete" && req.method === "POST") {
    const send = (status, data) => {
      res.writeHead(status, {"content-type": "application/json"});
      res.end(JSON.stringify(data));
    };
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body) > 4096) {
        tooLarge = true;
        send(413, {success: false, error: "request too large"});
      }
    });
    req.on("end", async () => {
      if (tooLarge) return;
      let payload;
      try { payload = JSON.parse(body); }
      catch { send(400, {success: false, error: "invalid request"}); return; }
      try {
        await withEmojiMutation(async () => {
          const sess = getRequestUser(req);
          if (!sess || !["admin", "owner"].includes(getRole(sess.email))) {
            send(403, {success: false, error: "forbidden"});
            return;
          }
          const shortcode = payload.shortcode;
          const existing = getCustomEmoji();
          if (typeof shortcode !== "string" || !Object.hasOwn(existing, shortcode)) {
            send(404, {success: false, error: "emoji not found"});
            return;
          }
          if (!process.env.AWS_S3_BUCKET || !process.env.AWS_S3_PUBLIC_URL) {
            send(503, {success: false, error: "emoji storage is not configured"});
            return;
          }
          await s3.send(new DeleteObjectCommand({
            Bucket: process.env.AWS_S3_BUCKET, Key: emojiStorageKey(existing[shortcode]),
          }));
          removeCustomEmoji(shortcode);
          io.emit("emojiUpdate", getCustomEmoji());
          send(200, {success: true});
        });
      } catch (e) {
        console.error("error deleting emoji:", e);
        send(500, {success: false, error: "failed to delete emoji; try again"});
      }
    });
    return true;
  }

  if (url.pathname === "/admin/emoji/sync" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { success: false, error: "invalid request" });
      return true;
    }
    const sess = getRequestUser(req);
    if (!sess || !["admin", "owner"].includes(getRole(sess.email))) {
      sendJson(res, 403, { success: false, error: "forbidden" });
      return true;
    }
    try {
      const result = await syncEmojisFromS3();
      if (!result) {
        sendJson(res, 503, { success: false, error: "emoji storage is not configured" });
        return true;
      }
      req.actionAuditDetails = result;
      sendJson(res, 200, { success: true, ...result });
    } catch (error) {
      console.error("emoji sync failed:", error);
      sendJson(res, 500, { success: false, error: "emoji sync failed; try again" });
    }
    return true;
  }
  return false;
}
