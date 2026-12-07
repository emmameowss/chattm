import { readFile } from "fs/promises";
import { existsSync } from "fs";
import { db } from "./connection.js";
import { getSetting, setSetting } from "./settings.js";
import { stmts as messagesStmts } from "./messages.js";
import { stmts as moderationStmts } from "./moderation.js";
import { stmts as usersStmts } from "./users.js";

const stmts = {
  setStrikes: db.prepare(
    `INSERT OR REPLACE INTO strikes (email, count) VALUES (?, ?)`,
  )
};

export async function migrateFromFiles() {
  if (getSetting("migrated_from_files") === "1") return;
  const migrated = [];

  async function tryJSON(path) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      return null;
    }
  }
  async function tryText(path) {
    try {
      return await readFile(path, "utf8");
    } catch {
      return null;
    }
  }

  if (existsSync("history.json")) {
    const data = await tryJSON("history.json");
    if (Array.isArray(data) && data.length) {
      const insert = db.transaction(() => {
        for (const m of data) {
          try {
            messagesStmts.insertMessage.run({
              id: m.id ?? crypto.randomUUID(),
              username: m.username ?? null,
              text: m.text ?? null,
              image: m.image ?? null,
              owner_email: m.ownerEmail ?? null,
              time: m.time ?? Date.now(),
              is_token: m.isToken ? 1 : 0,
              color: m.color ?? null,
              system: m.system ? 1 : 0,
            });
          } catch {}
        }
      });
      insert();
      migrated.push("history.json");
    }
  }



  if (existsSync("colors.json")) {
    const data = await tryJSON("colors.json");
    if (data && typeof data === "object") {
      const insert = db.transaction(() => {
        for (const [email, color] of Object.entries(data)) {
          try {
            usersStmts.setColor.run(email, color);
          } catch {}
        }
      });
      insert();
      migrated.push("colors.json");
    }
  }

  if (existsSync("mutes.json")) {
    const data = await tryJSON("mutes.json");
    if (data && typeof data === "object") {
      const insert = db.transaction(() => {
        for (const [email, m] of Object.entries(data)) {
          try {
            moderationStmts.setMute.run({
              email,
              reason: m.reason ?? null,
              until: m.until ?? null,
            });
          } catch {}
        }
      });
      insert();
      migrated.push("mutes.json");
    }
  }

  if (existsSync("strikes.json")) {
    const data = await tryJSON("strikes.json");
    if (data && typeof data === "object") {
      const insert = db.transaction(() => {
        for (const [email, count] of Object.entries(data)) {
          try {
            stmts.setStrikes.run(email, count);
          } catch {}
        }
      });
      insert();
      migrated.push("strikes.json");
    }
  }

  if (existsSync("banreasons.json")) {
    const reasons = (await tryJSON("banreasons.json")) ?? {};
    if (existsSync("bans.txt")) {
      const data = await tryText("bans.txt");
      if (data) {
        const insert = db.transaction(() => {
          for (const email of data.split("\n").filter(Boolean)) {
            try {
              moderationStmts.addBan.run(email, reasons[email] ?? null);
            } catch {}
          }
        });
        insert();
        migrated.push("bans.txt", "banreasons.json");
      }
    }
  }

  if (existsSync("ipbans.txt")) {
    const data = await tryText("ipbans.txt");
    if (data) {
      const insert = db.transaction(() => {
        for (const ip of data.split("\n").filter(Boolean)) {
          try {
            moderationStmts.addIpBan.run(ip);
          } catch {}
        }
      });
      insert();
      migrated.push("ipbans.txt");
    }
  }

  if (existsSync("maintenance.json")) {
    const data = await tryJSON("maintenance.json");
    if (data) {
      if (data.maintenance !== undefined)
        setSetting("maintenance", data.maintenance ? "1" : "0");
      if (data.reason !== undefined)
        setSetting("maintenance_reason", data.reason);
      migrated.push("maintenance.json");
    }
  }

  setSetting("migrated_from_files", "1");
  if (migrated.length) {
    console.log(`migrated from legacy files: ${migrated.join(", ")}`);
  }
}
