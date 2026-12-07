import formidable from "formidable";
import { randomBytes } from "crypto";
import { readFile, appendFile } from "fs/promises";
import { extname } from "path";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { s3 } from "../context.js";
import { isBanned, setProfileBanner } from "../db/index.js";
import { getClientIp } from "../lib/http.js";
import { imageTypeOf } from "../lib/profile.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { getRequestUser } from "../services/auth.js";
import { isMuted } from "../services/messages.js";
import { deleteBannerObject, announceProfileChange } from "../services/profiles.js";

export async function handleUploadRoutes(req, res, url) {
  if (url.pathname === "/upload") {
    const allowedOrigins = [
      "http://localhost:3000",
      "https://chattm.app",
      "https://beta.chattm.app",
    ];
    const origin = req.headers.origin;
    if (allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    }
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    const uploadIp = getClientIp(req);
    if (!checkRateLimit(uploadIp, "upload", 50, 60 * 60 * 1000)) {
      res.writeHead(429);
      res.end(JSON.stringify({ error: "too many uploads, try again later" }));
      return true;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return true;
    }

    if (req.method !== "POST") {
      res.writeHead(405);
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return true;
    }

    const uploadSession = getRequestUser(req);
    if (!uploadSession) {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return true;
    }
    if (isBanned(uploadSession.email)) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "banned" }));
      return true;
    }
    const isBanner = url.searchParams.get("banner") === "1";
    if (
      (url.searchParams.get("avatar") !== "1" || isBanner) &&
      isMuted(uploadSession.email)
    ) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "you are muted" }));
      return true;
    }

    const form = formidable({ maxFileSize: 50 * 1024 * 1024 });
    form.parse(req, async (err, fields, files) => {
      if (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      try {
        if (!files.file || !files.file[0]) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "No file uploaded" }));
          return;
        }

        const file = files.file[0];
        if (isBanner) {
          if (file.size > 5 * 1024 * 1024) {
            res.writeHead(413);
            res.end(JSON.stringify({ error: "banner must be 5 MB or smaller" }));
            return;
          }
          const bannerBuffer = await readFile(file.filepath);
          const bannerType = imageTypeOf(bannerBuffer);
          if (!bannerType) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "banner must be a PNG, JPEG, WebP or GIF" }));
            return;
          }
          const bannerKey = `banners/${Date.now()}-${randomBytes(6).toString("hex")}${bannerType.ext}`;
          await s3.send(
            new PutObjectCommand({
              Bucket: process.env.AWS_S3_BUCKET,
              Key: bannerKey,
              Body: bannerBuffer,
              ContentType: bannerType.mime,
              ACL: "public-read",
            }),
          );
          const bannerUrl = `${process.env.AWS_S3_PUBLIC_URL}/${bannerKey}`;
          const previousKey = setProfileBanner(uploadSession.email, { url: bannerUrl, key: bannerKey });
          await deleteBannerObject(previousKey);
          announceProfileChange(uploadSession.email);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ url: bannerUrl }));
          return;
        }
        const isAvatar = url.searchParams.get("avatar") === "1";
        const imageTypes = [
          "image/jpeg",
          "image/png",
          "image/gif",
          "image/webp",
        ];
        const allowedTypes = isAvatar
          ? imageTypes
          : [
            ...imageTypes,
            "video/mp4",
            "video/quicktime",
            "audio/mpeg",
            "audio/ogg",
            "audio/wav",
            "application/pdf",
            "text/plain",
            "text/markdown",
            "application/zip",
            "application/x-rar-compressed",
            "application/x-7z-compressed",
            "application/x-tar",
            "application/gzip",
            "application/json",
            "text/csv",
            "image/vnd.adobe.photoshop",
            "application/figma",
          ];
        if (!allowedTypes.includes(file.mimetype)) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "file type not allowed" }));
          return;
        }

        const fileBuffer = await readFile(file.filepath);
        const detectedType = imageTypeOf(fileBuffer);
        const imageUpload = imageTypes.includes(file.mimetype);
        if (imageUpload && (!detectedType || detectedType.mime !== file.mimetype)) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "file content does not match its image type" }));
          return;
        }
        const ext = extname(file.originalFilename || "")
          .toLowerCase()
          .replace(/[^a-z0-9.]/g, "")
          .slice(0, 10);
        const folder = isAvatar ? "avatars" : "uploads";
        const key = `${folder}/${Date.now()}-${randomBytes(6).toString("hex")}${ext}`;

        await s3.send(
          new PutObjectCommand({
            Bucket: process.env.AWS_S3_BUCKET,
            Key: key,
            Body: fileBuffer,
            ContentType: detectedType?.mime || file.mimetype,
            ContentDisposition: imageUpload ? "inline" : "attachment",
            ACL: "public-read",
          }),
        );

        const publicUrl = `${process.env.AWS_S3_PUBLIC_URL}/${key}`;

        const userEmail = uploadSession.email;
        const uUsername = fields.username?.[0] || "unknown";
        await appendFile(
          "uploads.log",
          `${new Date().toISOString()}: ${userEmail} (${uUsername}): ${publicUrl}\n`,
        );

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ url: publicUrl }));
      } catch (e) {
        console.error("Upload error:", e);
        res.writeHead(500);
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return true;
  }
  return false;
}
