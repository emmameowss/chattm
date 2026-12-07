import { db } from "./connection.js";

const stmts = {
  getCustomEmoji: db.prepare(
    `SELECT shortcode, url FROM custom_emoji ORDER BY shortcode`,
  ),
  addCustomEmoji: db.prepare(
    `INSERT OR REPLACE INTO custom_emoji (shortcode, url) VALUES (?, ?)`,
  ),
  removeCustomEmoji: db.prepare(`DELETE FROM custom_emoji WHERE shortcode = ?`),

  // Verified users
};

export function getCustomEmoji() {
  const result = {};
  for (const { shortcode, url } of stmts.getCustomEmoji.all())
    result[shortcode] = url;
  return result;
}

export function addCustomEmoji(shortcode, url) {
  stmts.addCustomEmoji.run(shortcode, url);
}

export function removeCustomEmoji(shortcode) {
  stmts.removeCustomEmoji.run(shortcode);
}
