import { Server } from "socket.io";
import { createServer } from "http";
import { createClerkClient } from "@clerk/backend";
import { readFile } from "fs/promises";
import { resolve } from "path";
import { S3Client } from "@aws-sdk/client-s3";
import { parseThemePresetIds } from "./lib/profile.js";
import { createAdminSecurity } from "./services/admin-security.js";
import { isTwoFactorExempt } from "./db/index.js";

export const themePresetIds = parseThemePresetIds(await readFile(resolve(process.cwd(), "../app/public/js/shared/name-colors.js"), "utf8"));

export const backgroundPresetIds = new Set([...themePresetIds, ...parseThemePresetIds(await readFile(resolve(process.cwd(), "../app/public/js/shared/backgrounds.js"), "utf8"))]);

export const httpServer = createServer();

export const io = new Server(httpServer, {
  cors: {
    credentials: true,
    origin: [
      "http://localhost:3000",
      "https://chattm.app",
      "https://beta.chattm.app",
    ],
  },
  maxHttpBufferSize: 1e6,
  pingInterval: 10000,
  pingTimeout: 60000,
});

export const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

// Clerk handles all real-account auth. The frontend signs users in with
// clerk-js, then POSTs the resulting session JWT to /clerk-login where we
// verify it here and mint one of our own SQLite sessions.
export const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });

export const adminSecurity = createAdminSecurity({ clerk, requireTwoFactor: process.env.ADMIN_2FA_REQUIRED !== "false", isExempt: isTwoFactorExempt });

// Origins allowed to present Clerk session tokens to /clerk-login. Set
// CLERK_AUTHORIZED_PARTIES to a comma-separated list of your frontend origins
// (e.g. "https://chat.emmameowss.gay,https://chattm.app") so a token minted for
// another origin can't be replayed against us. Left empty → check is skipped.
export const clerkAuthorizedParties = (process.env.CLERK_AUTHORIZED_PARTIES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export const PORT = process.env.PORT || 3000;
