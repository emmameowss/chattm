import { db } from "./connection.js";

const stmts = {
  countUsers: db.prepare(
    `SELECT COUNT(DISTINCT email) AS n FROM sessions WHERE clerk_id IS NOT NULL`,
  ),
  countMessages: db.prepare(
    `SELECT COUNT(*) AS n FROM messages WHERE system = 0`,
  ),
  countEmoji: db.prepare(`SELECT COUNT(*) AS n FROM custom_emoji`),
  countChannels: db.prepare(`SELECT COUNT(*) AS n FROM channels`),
  countReactions: db.prepare(`SELECT COUNT(*) AS n FROM message_reactions`),
  countPolls: db.prepare(`SELECT COUNT(*) AS n FROM polls`),
  hourlyMessages: db.prepare(
    `SELECT (time / 3600000) * 3600000 AS hour, COUNT(*) AS count FROM messages
     WHERE time >= ? AND system = 0 AND channel IN (SELECT name FROM channels)
     GROUP BY hour ORDER BY hour`,
  ),
  getTotalMessages: db.prepare(
    `SELECT value FROM settings WHERE key = 'total_messages_sent'`,
  ),

  // Profiles
};

export function getDbStats() {
  const totalRow = stmts.getTotalMessages.get();
  return {
    users: stmts.countUsers.get().n,
    messages: totalRow
      ? parseInt(totalRow.value, 10)
      : stmts.countMessages.get().n,
    emoji: stmts.countEmoji.get().n,
  };
}

export function getActivityStats(since) {
  return {
    channels: stmts.countChannels.get().n,
    reactions: stmts.countReactions.get().n,
    polls: stmts.countPolls.get().n,
    hourly: stmts.hourlyMessages.all(since),
  };
}
