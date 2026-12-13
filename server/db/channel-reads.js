import { db } from "./connection.js";
import { listChannels } from "./channels.js";

const stmts = {
  getReads: db.prepare(`SELECT channel, last_read FROM channel_reads WHERE email = ?`),
  insertRead: db.prepare(`INSERT OR IGNORE INTO channel_reads (email, channel, last_read) VALUES (?, ?, ?)`),
  upsertRead: db.prepare(`
    INSERT INTO channel_reads (email, channel, last_read) VALUES (@email, @channel, @time)
    ON CONFLICT (email, channel) DO UPDATE SET last_read = MAX(last_read, excluded.last_read)
  `),
  newestTime: db.prepare(`SELECT MAX(time) AS time FROM messages WHERE channel = ?`),
  unreadCount: db.prepare(`
    SELECT COUNT(*) AS count FROM messages
    WHERE channel = @channel AND time > @lastRead AND COALESCE(system, 0) = 0
      AND COALESCE(owner_email, '') != @email
      AND (owner_email IS NULL OR owner_email NOT IN (SELECT blocked FROM dm_blocks WHERE blocker = @email))
  `),
  lastMessage: db.prepare(`
    SELECT id, username, text, image, time FROM messages
    WHERE channel = @channel AND COALESCE(system, 0) = 0
      AND (owner_email IS NULL OR owner_email NOT IN (SELECT blocked FROM dm_blocks WHERE blocker = @email))
    ORDER BY time DESC LIMIT 1
  `),
};

export function channelSummariesFor(email) {
  const reads = new Map(stmts.getReads.all(email).map((row) => [row.channel, row.last_read]));
  const now = Date.now();
  return listChannels().map(({ name }) => {
    let lastRead = reads.get(name);
    if (lastRead == null) {
      stmts.insertRead.run(email, name, now);
      lastRead = now;
    }
    const last = stmts.lastMessage.get({ channel: name, email });
    return {
      name,
      unread: stmts.unreadCount.get({ channel: name, lastRead, email }).count,
      lastMessage: last ? { id: last.id, username: last.username, text: last.text, image: last.image, time: last.time } : null,
    };
  });
}

export function markChannelRead(email, channel) {
  const newest = stmts.newestTime.get(channel)?.time ?? 0;
  stmts.upsertRead.run({ email, channel, time: Math.max(newest, Date.now()) });
}
