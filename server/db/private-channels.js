import { db } from "./connection.js";

const channelColumns = {
  name: "name",
  topic: "topic",
  creatorEmail: "creator_email",
  invitePerm: "invite_perm",
  topicPerm: "topic_perm",
  pinPerm: "pin_perm",
};


const rankOrder = `CASE rank WHEN 'creator' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END`;

export function createPrivateChannelStore(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS pc_channels (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT,
      creator_email TEXT NOT NULL, original_creator_email TEXT NOT NULL, created_at INTEGER NOT NULL,
      invite_perm TEXT NOT NULL DEFAULT 'managers' CHECK (invite_perm IN ('managers','everyone')),
      topic_perm TEXT NOT NULL DEFAULT 'managers' CHECK (topic_perm IN ('managers','everyone')),
      pin_perm TEXT NOT NULL DEFAULT 'managers' CHECK (pin_perm IN ('managers','everyone'))
    );
    CREATE TABLE IF NOT EXISTS pc_members (
      channel_id TEXT NOT NULL, email TEXT NOT NULL,
      rank TEXT NOT NULL CHECK (rank IN ('creator','manager','member')),
      joined_at INTEGER NOT NULL, promoted_at INTEGER,
      PRIMARY KEY(channel_id, email)
    );
    CREATE INDEX IF NOT EXISTS idx_pc_members_email ON pc_members(email);
    CREATE TABLE IF NOT EXISTS pc_invites (
      id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, invitee_email TEXT NOT NULL,
      inviter_email TEXT NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(channel_id, invitee_email)
    );
    CREATE TABLE IF NOT EXISTS pc_messages (
      id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, owner_email TEXT NOT NULL,
      time INTEGER NOT NULL, payload_json TEXT NOT NULL,
      edited_at INTEGER, pinned_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_pc_messages_channel_time ON pc_messages(channel_id, time);
    CREATE TABLE IF NOT EXISTS pc_reactions (
      message_id TEXT NOT NULL, email TEXT NOT NULL, emoji TEXT NOT NULL,
      PRIMARY KEY(message_id, email, emoji)
    );
    CREATE TABLE IF NOT EXISTS pc_reads (
      channel_id TEXT NOT NULL, email TEXT NOT NULL, last_read_time INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(channel_id, email)
    );
  `);

  const channel = row => row ? {
    id: row.id,
    name: row.name,
    topic: row.topic,
    creatorEmail: row.creator_email,
    originalCreatorEmail: row.original_creator_email,
    createdAt: row.created_at,
    invitePerm: row.invite_perm,
    topicPerm: row.topic_perm,
    pinPerm: row.pin_perm,
  } : null;

  const member = row => row ? {
    email: row.email,
    rank: row.rank,
    joinedAt: row.joined_at,
    promotedAt: row.promoted_at,
  } : null;

  const invite = row => row ? {
    id: row.id,
    channelId: row.channel_id,
    inviteeEmail: row.invitee_email,
    inviterEmail: row.inviter_email,
    createdAt: row.created_at,
  } : null;

  const message = row => row && !row.deleted ? {
    ...JSON.parse(row.payload_json),
    id: row.id,
    channelId: row.channel_id,
    ownerEmail: row.owner_email,
    time: row.time,
    editedAt: row.edited_at,
    pinnedAt: row.pinned_at,
  } : null;

  const rawMessage = id => database.prepare("SELECT * FROM pc_messages WHERE id = ?").get(id);

  const unreadCount = (channelId, email) => database.prepare(`SELECT COUNT(*) AS n FROM pc_messages
    WHERE channel_id = ? AND deleted = 0 AND owner_email != ?
    AND time > COALESCE((SELECT last_read_time FROM pc_reads WHERE channel_id = ? AND email = ?), 0)`)
    .get(channelId, email, channelId, email).n;

  const deleteChannel = database.transaction(id => {
    database.prepare("DELETE FROM pc_reactions WHERE message_id IN (SELECT id FROM pc_messages WHERE channel_id = ?)").run(id);
    for (const table of ["pc_messages", "pc_members", "pc_invites", "pc_reads"]) {
      database.prepare(`DELETE FROM ${table} WHERE channel_id = ?`).run(id);
    }
    database.prepare("DELETE FROM pc_channels WHERE id = ?").run(id);
  });

  const createChannel = database.transaction(({ id, name, creatorEmail, now }) => {
    database.prepare(`INSERT INTO pc_channels (id, name, creator_email, original_creator_email, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(id, name, creatorEmail, creatorEmail, now);
    database.prepare(`INSERT INTO pc_members (channel_id, email, rank, joined_at) VALUES (?, ?, 'creator', ?)`)
      .run(id, creatorEmail, now);
    return channel(database.prepare("SELECT * FROM pc_channels WHERE id = ?").get(id));
  });

  const deleteMessage = database.transaction(id => {
    database.prepare("UPDATE pc_messages SET deleted = 1, payload_json = '{}', pinned_at = NULL WHERE id = ?").run(id);
    database.prepare("DELETE FROM pc_reactions WHERE message_id = ?").run(id);
  });

  const removeMember = database.transaction((channelId, email) => {
    database.prepare("DELETE FROM pc_members WHERE channel_id = ? AND email = ?").run(channelId, email);
    database.prepare("DELETE FROM pc_reads WHERE channel_id = ? AND email = ?").run(channelId, email);
  });

  const toggleReaction = database.transaction((messageId, email, emoji, maxDistinct) => {
    const existing = database.prepare("SELECT 1 FROM pc_reactions WHERE message_id = ? AND email = ? AND emoji = ?")
      .get(messageId, email, emoji);
    if (existing) {
      database.prepare("DELETE FROM pc_reactions WHERE message_id = ? AND email = ? AND emoji = ?").run(messageId, email, emoji);
      return "removed";
    }
    const distinct = database.prepare("SELECT COUNT(DISTINCT emoji) AS n FROM pc_reactions WHERE message_id = ?")
      .get(messageId).n;
    if (distinct >= maxDistinct) {
      const used = database.prepare("SELECT 1 FROM pc_reactions WHERE message_id = ? AND emoji = ? LIMIT 1")
        .get(messageId, emoji);
      if (!used) return "limit";
    }
    database.prepare("INSERT INTO pc_reactions (message_id, email, emoji) VALUES (?, ?, ?)").run(messageId, email, emoji);
    return "added";
  });

  return {
    createChannel,
    getChannel: id => channel(database.prepare("SELECT * FROM pc_channels WHERE id = ?").get(id)),
    updateChannel(id, fields) {
      const keys = Object.keys(fields).filter(key => channelColumns[key] && fields[key] !== undefined);
      if (!keys.length) return;
      database.prepare(`UPDATE pc_channels SET ${keys.map(key => `${channelColumns[key]} = ?`).join(", ")} WHERE id = ?`)
        .run(...keys.map(key => fields[key]), id);
    },
    deleteChannel,
    countCreated: email => database.prepare("SELECT COUNT(*) AS n FROM pc_channels WHERE original_creator_email = ?")
      .get(email).n,
    channelIdsOf: email => database.prepare("SELECT channel_id FROM pc_members WHERE email = ?").all(email)
      .map(row => row.channel_id),
    listForMember: email => database.prepare(`SELECT c.*, m.rank FROM pc_members m
      JOIN pc_channels c ON c.id = m.channel_id WHERE m.email = ? ORDER BY c.created_at, c.id`).all(email)
      .map(row => ({ ...channel(row), rank: row.rank, unread: unreadCount(row.id, email) })),
    getMember: (channelId, email) => member(database.prepare("SELECT * FROM pc_members WHERE channel_id = ? AND email = ?")
      .get(channelId, email)),
    listMembers: channelId => database.prepare(`SELECT * FROM pc_members WHERE channel_id = ?
      ORDER BY ${rankOrder}, joined_at, email`).all(channelId).map(member),
    addMember(channelId, email, rank, now) {
      database.prepare("INSERT INTO pc_members (channel_id, email, rank, joined_at, promoted_at) VALUES (?, ?, ?, ?, ?)")
        .run(channelId, email, rank, now, rank === "manager" ? now : null);
    },
    removeMember,
    setRank(channelId, email, rank, now) {
      database.prepare("UPDATE pc_members SET rank = ?, promoted_at = ? WHERE channel_id = ? AND email = ?")
        .run(rank, rank === "manager" ? now : null, channelId, email);
    },
    nextCreator(channelId, excludingEmail) {
      const row = database.prepare(`SELECT email FROM pc_members WHERE channel_id = ? AND email != ?
        ORDER BY CASE rank WHEN 'manager' THEN 0 ELSE 1 END,
        CASE rank WHEN 'manager' THEN promoted_at ELSE joined_at END, joined_at, email LIMIT 1`)
        .get(channelId, excludingEmail);
      return row ? row.email : null;
    },
    seatCount: channelId => database.prepare(`SELECT
      (SELECT COUNT(*) FROM pc_members WHERE channel_id = ?) +
      (SELECT COUNT(*) FROM pc_invites WHERE channel_id = ?) AS n`).get(channelId, channelId).n,
    createInvite({ id, channelId, inviteeEmail, inviterEmail, now }) {
      database.prepare(`INSERT INTO pc_invites (id, channel_id, invitee_email, inviter_email, created_at)
        VALUES (?, ?, ?, ?, ?)`).run(id, channelId, inviteeEmail, inviterEmail, now);
      return invite(database.prepare("SELECT * FROM pc_invites WHERE id = ?").get(id));
    },
    getInvite: id => invite(database.prepare("SELECT * FROM pc_invites WHERE id = ?").get(id)),
    findInvite: (channelId, email) => invite(database.prepare(
      "SELECT * FROM pc_invites WHERE channel_id = ? AND invitee_email = ?").get(channelId, email)),
    invitesFor: email => database.prepare("SELECT * FROM pc_invites WHERE invitee_email = ? ORDER BY created_at, id")
      .all(email).map(invite),
    invitesForChannel: channelId => database.prepare("SELECT * FROM pc_invites WHERE channel_id = ? ORDER BY created_at, id")
      .all(channelId).map(invite),
    pendingSentCount: email => database.prepare("SELECT COUNT(*) AS n FROM pc_invites WHERE inviter_email = ?")
      .get(email).n,
    deleteInvite(id) { database.prepare("DELETE FROM pc_invites WHERE id = ?").run(id); },
    addMessage({ id, channelId, ownerEmail, time, payload }) {
      database.prepare(`INSERT INTO pc_messages (id, channel_id, owner_email, time, payload_json)
        VALUES (?, ?, ?, ?, ?)`).run(id, channelId, ownerEmail, time, JSON.stringify(payload));
      return message(rawMessage(id));
    },
    getMessage: id => message(rawMessage(id)),
    history: (channelId, limit = 100) => database.prepare(`SELECT * FROM (
      SELECT rowid AS seq, * FROM pc_messages WHERE channel_id = ? AND deleted = 0 ORDER BY time DESC, rowid DESC LIMIT ?
    ) ORDER BY time, seq`).all(channelId, limit).map(message),
    around(id, size = 40) {
      const target = database.prepare("SELECT rowid AS seq, channel_id, time FROM pc_messages WHERE id = ? AND deleted = 0").get(id);
      if (!target) return [];
      const { channel_id: channelId, time, seq } = target;
      const before = database.prepare(`SELECT * FROM pc_messages WHERE channel_id = ? AND deleted = 0
        AND (time, rowid) < (?, ?) ORDER BY time DESC, rowid DESC LIMIT ?`).all(channelId, time, seq, size).reverse();
      const after = database.prepare(`SELECT * FROM pc_messages WHERE channel_id = ? AND deleted = 0
        AND (time, rowid) >= (?, ?) ORDER BY time, rowid LIMIT ?`).all(channelId, time, seq, size + 1);
      return [...before, ...after].map(message);
    },
    editMessage(id, text, now) {
      const row = rawMessage(id);
      if (!row || row.deleted) return;
      const payload = { ...JSON.parse(row.payload_json), text };
      database.prepare("UPDATE pc_messages SET payload_json = ?, edited_at = ? WHERE id = ?")
        .run(JSON.stringify(payload), now, id);
    },
    setPinned(id, nowOrNull) {
      database.prepare("UPDATE pc_messages SET pinned_at = ? WHERE id = ?").run(nowOrNull, id);
    },
    pinned: channelId => database.prepare(`SELECT * FROM pc_messages WHERE channel_id = ? AND deleted = 0
      AND pinned_at IS NOT NULL ORDER BY pinned_at, rowid`).all(channelId).map(message),
    deleteMessage,
    ownMessages: email => database.prepare("SELECT * FROM pc_messages WHERE owner_email = ? AND deleted = 0 ORDER BY time, rowid")
      .all(email).map(message),
    toggleReaction,
    reactions: messageId => database.prepare("SELECT email, emoji FROM pc_reactions WHERE message_id = ? ORDER BY rowid")
      .all(messageId),
    markRead(channelId, email, time) {
      database.prepare(`INSERT INTO pc_reads (channel_id, email, last_read_time) VALUES (?, ?, ?)
        ON CONFLICT(channel_id, email) DO UPDATE SET last_read_time = MAX(last_read_time, excluded.last_read_time)`)
        .run(channelId, email, time);
    },
    unreadCount,
  };
}


export const pcStore = createPrivateChannelStore(db);
