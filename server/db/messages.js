import { db } from "./connection.js";
import { deleteChannelPollRows } from "./polls.js";
import { stmts as usersStmts, getHandle } from "./users.js";

function historySql(source) {
  return `
    SELECT m.*, CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           r.username AS reply_username, r.owner_email AS reply_owner_email, r.system AS reply_system,
           r.text AS reply_text, r.image AS reply_image,
           r.color AS reply_color, r.avatar_url AS reply_avatar,
           r.is_token AS reply_is_token, r.is_verified AS reply_is_verified,
           CASE WHEN rv2.email IS NOT NULL THEN 1 ELSE 0 END AS reply_red_verified,
           us.badge_display AS badge_display, us2.badge_display AS reply_badge_display,
           ro.role AS owner_role, ro2.role AS reply_owner_role
    FROM ${source} m
    LEFT JOIN red_verified_users rv ON rv.email = m.owner_email
    LEFT JOIN user_settings us ON us.email = m.owner_email
    LEFT JOIN roles ro ON ro.email = m.owner_email
    LEFT JOIN messages r ON r.id = m.reply_to
    LEFT JOIN red_verified_users rv2 ON rv2.email = r.owner_email
    LEFT JOIN user_settings us2 ON us2.email = r.owner_email
    LEFT JOIN roles ro2 ON ro2.email = r.owner_email
    ORDER BY m.time ASC
  `;
}

export const stmts = {
  insertMessage: db.prepare(`
    INSERT OR REPLACE INTO messages (id, username, text, image, owner_email, time, is_token, color, system, mentions, avatar_url, is_verified, reply_to, channel, via)
    VALUES (@id, @username, @text, @image, @owner_email, @time, @is_token, @color, @system, @mentions, @avatar_url, @is_verified, @reply_to, @channel, @via)
  `),
  getMessages: db.prepare(historySql("(SELECT * FROM messages WHERE channel = ? ORDER BY time DESC LIMIT 100)")),
  getMessagesBefore: db.prepare(historySql("(SELECT * FROM messages WHERE channel = ? AND time < ? ORDER BY time DESC LIMIT ?)")),
  getAllMessages: db.prepare(`
    SELECT m.*, CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           r.username AS reply_username, r.owner_email AS reply_owner_email, r.system AS reply_system,
           r.text AS reply_text, r.image AS reply_image,
           r.color AS reply_color, r.avatar_url AS reply_avatar,
           r.is_token AS reply_is_token, r.is_verified AS reply_is_verified,
           CASE WHEN rv2.email IS NOT NULL THEN 1 ELSE 0 END AS reply_red_verified,
           us.badge_display AS badge_display, us2.badge_display AS reply_badge_display,
           ro.role AS owner_role, ro2.role AS reply_owner_role
    FROM messages m
    LEFT JOIN red_verified_users rv ON rv.email = m.owner_email
    LEFT JOIN user_settings us ON us.email = m.owner_email
    LEFT JOIN roles ro ON ro.email = m.owner_email
    LEFT JOIN messages r ON r.id = m.reply_to
    LEFT JOIN red_verified_users rv2 ON rv2.email = r.owner_email
    LEFT JOIN user_settings us2 ON us2.email = r.owner_email
    LEFT JOIN roles ro2 ON ro2.email = r.owner_email
    ORDER BY m.time ASC
  `),
  getMessageById: db.prepare(`
    SELECT m.*, CASE WHEN rv.email IS NOT NULL THEN 1 ELSE 0 END AS red_verified,
           r.username AS reply_username, r.owner_email AS reply_owner_email, r.system AS reply_system,
           r.text AS reply_text, r.image AS reply_image,
           r.color AS reply_color, r.avatar_url AS reply_avatar,
           r.is_token AS reply_is_token, r.is_verified AS reply_is_verified,
           CASE WHEN rv2.email IS NOT NULL THEN 1 ELSE 0 END AS reply_red_verified,
           us.badge_display AS badge_display, us2.badge_display AS reply_badge_display,
           ro.role AS owner_role, ro2.role AS reply_owner_role
    FROM messages m
    LEFT JOIN red_verified_users rv ON rv.email = m.owner_email
    LEFT JOIN user_settings us ON us.email = m.owner_email
    LEFT JOIN roles ro ON ro.email = m.owner_email
    LEFT JOIN messages r ON r.id = m.reply_to
    LEFT JOIN red_verified_users rv2 ON rv2.email = r.owner_email
    LEFT JOIN user_settings us2 ON us2.email = r.owner_email
    LEFT JOIN roles ro2 ON ro2.email = r.owner_email
    WHERE m.id = ?
  `),
  deleteMessage: db.prepare(`DELETE FROM messages WHERE id = ?`),
  clearMessages: db.prepare(`DELETE FROM messages WHERE channel = ?`),
  deleteMessageEdits: db.prepare(`DELETE FROM message_edits WHERE message_id = ?`),
  deleteChannelMessageEdits: db.prepare(
    `DELETE FROM message_edits WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`,
  ),
  insertMessageEdit: db.prepare(
    `INSERT INTO message_edits (message_id, previous_text, editor_email, edited_at) VALUES (?, ?, ?, ?)`,
  ),
  updateMessageText: db.prepare(`UPDATE messages SET text = ?, mentions = ?, edited_at = ? WHERE id = ?`),
  setMessagePin: db.prepare(`UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE id = ?`),
  getPinnedIds: db.prepare(`SELECT id FROM messages WHERE channel = ? AND pinned_at IS NOT NULL ORDER BY pinned_at DESC`),

  // Reactions,
  insertReaction: db.prepare(
    `INSERT OR IGNORE INTO message_reactions (message_id, emoji, email, created_at) VALUES (?, ?, ?, ?)`,
  ),
  deleteReaction: db.prepare(
    `DELETE FROM message_reactions WHERE message_id = ? AND emoji = ? AND email = ?`,
  ),
  hasReaction: db.prepare(
    `SELECT 1 FROM message_reactions WHERE message_id = ? AND emoji = ? AND email = ?`,
  ),
  countReactionEmoji: db.prepare(
    `SELECT COUNT(DISTINCT emoji) AS count FROM message_reactions WHERE message_id = ?`,
  ),
  getMessageReactions: db.prepare(`
    SELECT r.message_id, r.emoji, r.email, u.username
    FROM message_reactions r LEFT JOIN usernames u ON u.email = r.email
    WHERE r.message_id = ? ORDER BY r.created_at ASC
  `),
  getChannelReactions: db.prepare(`
    SELECT r.message_id, r.emoji, r.email, u.username
    FROM message_reactions r LEFT JOIN usernames u ON u.email = r.email
    WHERE r.message_id IN (SELECT id FROM messages WHERE channel = ? ORDER BY time DESC LIMIT 100)
    ORDER BY r.created_at ASC
  `),
  getChannelReactionsBefore: db.prepare(`
    SELECT r.message_id, r.emoji, r.email, u.username
    FROM message_reactions r LEFT JOIN usernames u ON u.email = r.email
    WHERE r.message_id IN (SELECT id FROM messages WHERE channel = ? AND time < ? ORDER BY time DESC LIMIT ?)
    ORDER BY r.created_at ASC
  `),
  deleteMessageReactions: db.prepare(`DELETE FROM message_reactions WHERE message_id = ?`),
  deleteChannelReactions: db.prepare(
    `DELETE FROM message_reactions WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`,
  ),

  // Channels,
  deleteMessagePoll: db.prepare(`DELETE FROM polls WHERE message_id = ?`),
  deleteMessagePollOptions: db.prepare(`DELETE FROM poll_options WHERE message_id = ?`),
  deleteMessagePollVotes: db.prepare(`DELETE FROM poll_votes WHERE message_id = ?`),
  incrTotalMessages: db.prepare(
    `INSERT INTO settings (key, value) VALUES ('total_messages_sent', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
  )
};

export const BADGE_DISPLAY_VALUES = ["none", "verified", "red", "owner"];

export function applyBadgeDisplay({ owner, verified, redVerified }, display, role = "user") {
  const has = { owner: !!owner, verified: !!verified, red: !!redVerified };
  const allUnlocked = ["admin", "owner"].includes(role);
  if (display === "none") return { owner: false, verified: false, redVerified: false };
  if (display && (allUnlocked || has[display])) return { owner: display === "owner", verified: display === "verified", redVerified: display === "red" };
  return { owner: has.owner, verified: has.verified, redVerified: has.red };
}

function currentName(email, system, stored) {
  if (!email || system || stored == null) return stored;
  return usersStmts.getStoredUsername.get(email)?.username ?? stored;
}

function mapMessageRow(row) {
  const badges = applyBadgeDisplay({ owner: row.is_token, verified: row.is_verified, redVerified: row.red_verified }, row.badge_display, row.owner_role);
  const replyBadges = applyBadgeDisplay({ owner: row.reply_is_token, verified: row.reply_is_verified, redVerified: row.reply_red_verified }, row.reply_badge_display, row.reply_owner_role);
  return {
    id: row.id,
    username: currentName(row.owner_email, row.system, row.username),
    handle: row.system ? null : getHandle(row.owner_email),
    text: row.text,
    image: row.image,
    ownerEmail: row.owner_email,
    time: row.time,
    isToken: badges.owner,
    color: row.color,
    system: !!row.system,
    channel: row.channel ?? "main",
    mentions: JSON.parse(row.mentions || "[]"),
    avatar: row.avatar_url ?? null,
    verified: badges.verified,
    redVerified: badges.redVerified,
    via: row.via ?? null,
    editedAt: row.edited_at ?? null,
    pinned: row.pinned_at != null,
    replyTo: row.reply_to
      ? {
          id: row.reply_to,
          username: currentName(row.reply_owner_email, row.reply_system, row.reply_username ?? null),
          handle: row.reply_system ? null : getHandle(row.reply_owner_email),
          text: row.reply_text ?? null,
          image: row.reply_image ?? null,
          color: row.reply_color ?? null,
          avatar: row.reply_avatar ?? null,
          isToken: replyBadges.owner,
          verified: replyBadges.verified,
          redVerified: replyBadges.redVerified,
          deleted: row.reply_username == null,
        }
      : null,
  };
}

export function getAllHistory() {
  return stmts.getAllMessages.all().map(mapMessageRow);
}

export function getHistory(channel = "main") {
  const reactions = new Map();
  for (const row of stmts.getChannelReactions.all(channel)) {
    if (!reactions.has(row.message_id)) reactions.set(row.message_id, []);
    reactions.get(row.message_id).push(mapReactionRow(row));
  }
  return stmts.getMessages.all(channel).map(row => ({
    ...mapMessageRow(row),
    reactions: reactions.get(row.id) ?? [],
  }));
}

export function getHistoryBefore(channel, before, limit = 50) {
  const reactions = new Map();
  for (const row of stmts.getChannelReactionsBefore.all(channel, before, limit)) {
    if (!reactions.has(row.message_id)) reactions.set(row.message_id, []);
    reactions.get(row.message_id).push(mapReactionRow(row));
  }
  return stmts.getMessagesBefore.all(channel, before, limit).map(row => ({
    ...mapMessageRow(row),
    reactions: reactions.get(row.id) ?? [],
  }));
}

function mapReactionRow(row) {
  return { emoji: row.emoji, email: row.email, username: row.username || row.email.split("@")[0] };
}

export function getMessageReactions(messageId) {
  return stmts.getMessageReactions.all(messageId).map(mapReactionRow);
}

export function toggleReaction(messageId, emoji, email, maxEmoji) {
  return db.transaction(() => {
    if (stmts.hasReaction.get(messageId, emoji, email)) {
      stmts.deleteReaction.run(messageId, emoji, email);
      return "removed";
    }
    const existingEmoji = stmts.getMessageReactions.all(messageId).some(row => row.emoji === emoji);
    if (!existingEmoji && stmts.countReactionEmoji.get(messageId).count >= maxEmoji) return "limit";
    stmts.insertReaction.run(messageId, emoji, email, Date.now());
    return "added";
  })();
}

export function getMessageById(id) {
  const row = stmts.getMessageById.get(id);
  return row ? mapMessageRow(row) : null;
}

export function getMessagesAround(id, size = 40) {
  const target = db.prepare("SELECT rowid AS seq, channel, time FROM messages WHERE id = ?").get(id);
  if (!target) return [];
  const { channel, time, seq } = target;
  const before = db.prepare(`SELECT id FROM messages WHERE channel = ? AND (time, rowid) < (?, ?)
    ORDER BY time DESC, rowid DESC LIMIT ?`).all(channel, time, seq, size).reverse();
  const after = db.prepare(`SELECT id FROM messages WHERE channel = ? AND (time, rowid) > (?, ?)
    ORDER BY time, rowid LIMIT ?`).all(channel, time, seq, size);
  return [...before, { id }, ...after].map(row => ({ ...getMessageById(row.id), reactions: getMessageReactions(row.id) }));
}

export function editMessageText(id, text, mentions, editorEmail) {
  return db.transaction(() => {
    const current = db.prepare("SELECT text FROM messages WHERE id = ?").get(id);
    if (!current) return null;
    const editedAt = Date.now();
    stmts.insertMessageEdit.run(id, current.text, editorEmail, editedAt);
    stmts.updateMessageText.run(text, JSON.stringify(mentions), editedAt, id);
    return editedAt;
  })();
}

export function setMessagePinned(id, pinnedBy) {
  stmts.setMessagePin.run(pinnedBy ? Date.now() : null, pinnedBy ?? null, id);
}

export function getPinnedMessages(channel) {
  return stmts.getPinnedIds.all(channel).map(row => getMessageById(row.id)).filter(Boolean);
}

export function addMessage(msg) {
  stmts.insertMessage.run({
    id: msg.id,
    username: msg.username,
    text: msg.text ?? null,
    image: msg.image ?? null,
    owner_email: msg.ownerEmail ?? null,
    time: msg.time,
    is_token: msg.isToken ? 1 : 0,
    color: msg.color ?? null,
    system: msg.system ? 1 : 0,
    mentions: JSON.stringify(msg.mentions ?? []),
    avatar_url: msg.avatar ?? null,
    is_verified: msg.verified ? 1 : 0,
    reply_to: msg.replyTo ?? null,
    channel: msg.channel ?? "main",
    via: msg.via ?? null,
  });
  if (!msg.system) stmts.incrTotalMessages.run();
}

export function deleteMessage(id) {
  db.transaction(() => {
    stmts.deleteMessageReactions.run(id);
    stmts.deleteMessageEdits.run(id);
    stmts.deleteMessagePollVotes.run(id);
    stmts.deleteMessagePollOptions.run(id);
    stmts.deleteMessagePoll.run(id);
    stmts.deleteMessage.run(id);
  })();
}

export function clearMessages(channel = "main") {
  db.transaction(() => {
    stmts.deleteChannelReactions.run(channel);
    stmts.deleteChannelMessageEdits.run(channel);
    deleteChannelPollRows(channel);
    stmts.clearMessages.run(channel);
  })();
}

export function getChannelMessages(channel, { before = null, limit = 50 } = {}) {
  const rows = db.prepare(`SELECT id, username, text, image, owner_email, time, channel, reply_to, via, edited_at
    FROM messages WHERE channel = ? AND COALESCE(system, 0) = 0 AND (? IS NULL OR time < ?)
    ORDER BY time DESC LIMIT ?`).all(channel, before, before, limit);
  return rows.reverse();
}

export function searchMessages(query, { channel = null, limit = 25, viewerEmail = null } = {}) {
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db.prepare(`SELECT id, username, text, image, owner_email, time, channel, reply_to, via, edited_at
    FROM messages WHERE COALESCE(system, 0) = 0 AND text LIKE ? ESCAPE '\\' AND (? IS NULL OR channel = ?)
      AND (? IS NULL OR owner_email IS NULL
        OR owner_email NOT IN (SELECT blocked FROM dm_blocks WHERE blocker = ?))
    ORDER BY time DESC LIMIT ?`).all(pattern, channel, channel, viewerEmail, viewerEmail, limit);
}
