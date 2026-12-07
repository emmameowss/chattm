import "dotenv/config";
import Database from "better-sqlite3";

const dbPath = process.env.DB_PATH || "./chat.db";
const db = new Database(dbPath, { fileMustExist: true });
const setSetting = db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`);

db.transaction(() => {
  setSetting.run("maintenance", "0");
  setSetting.run("maintenance_reason", "");
  setSetting.run("maintenance_until", "");
})();
db.close();

console.log(`maintenance turned off in ${dbPath}`);
console.log("restart the server for a running instance to pick this up");
