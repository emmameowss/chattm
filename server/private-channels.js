import { randomUUID } from "node:crypto";

const channelColumns = {
  name: "name",
  topic: "topic",
  creatorEmail: "creator_email",
  invitePerm: "invite_perm",
  topicPerm: "topic_perm",
  pinPerm: "pin_perm",
};

const namePattern = /^[a-z0-9-]{1,24}$/;
const maxTopicLength = 200;
const maxSeats = 50;
const maxPendingSent = 10;
const staffRoles = ["mod", "admin", "owner"];
const permissionKeys = { invite: "invitePerm", topic: "topicPerm", pin: "pinPerm" };
const permissionValues = ["managers", "everyone"];

function fail(message, statusCode = 403) { throw Object.assign(new Error(message), { statusCode }); }

const isManager = rank => rank === "creator" || rank === "manager";

export function canDo(channel, rank, perm) {
  return isManager(rank) || channel[permissionKeys[perm]] === "everyone";
}

function channelName(raw) {
  if (typeof raw !== "string") fail("invalid channel name (use a-z, 0-9, - ; max 24)", 400);
  const name = raw.trim().toLowerCase().replace(/\s+/g, "-");
  if (!namePattern.test(name)) fail("invalid channel name (use a-z, 0-9, - ; max 24)", 400);
  return name;
}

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

export function createPrivateChannelService(deps) {
  const { store, io, getSession, isBanned, getRole, identity, getEmailByHandle, hasBlock, allowsInvites } = deps;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const room = channelId => `pc:${channelId}`;
  const username = email => identity(email).username;
  const handleOf = email => identity(email).handle ?? null;

  function liveSockets(email) {
    const result = [];
    for (const socket of io.sockets.sockets.values()) {
      const session = getSession(socket.appSessionId);
      if (session?.email !== email || isBanned(email)) continue;
      if (deps.sessionAllowed && !deps.sessionAllowed(session)) continue;
      result.push(socket);
    }
    return result;
  }
  function emitMember(email, event, payload, channelId, only = () => true) {
    if (channelId != null && !store.getMember(channelId, email)) return;
    for (const socket of liveSockets(email)) if (only(socket)) socket.emit(event, payload);
  }
  function emitMembers(channelId, event, build) {
    for (const member of store.listMembers(channelId)) emitMember(member.email, event, build(member.email), channelId);
  }
  const viewing = (email, channelId) => liveSockets(email).some(socket => socket.currentPrivate === channelId);
  function listFor(email) {
    return {
      channels: store.listForMember(email).map(c => ({ id: c.id, name: c.name, topic: c.topic, rank: c.rank, unread: c.unread })),
      invites: store.invitesFor(email).map(invite => ({ id: invite.id, channelId: invite.channelId,
        channelName: store.getChannel(invite.channelId)?.name ?? "", inviter: username(invite.inviterEmail) })),
    };
  }
  const updateList = email => emitMember(email, "pcList", listFor(email));
  function membersChanged(channelId) {
    for (const member of store.listMembers(channelId)) emitMember(member.email, "pcMembersChanged", { channelId }, channelId);
  }
  function reactionsFor(messageId, viewer) {
    const reactions = store.reactions(messageId).map(reaction => ({ ...reaction, username: username(reaction.email) }));
    return deps.summarizeReactions(reactions, viewer);
  }
  function replyFor(message, viewer) {
    if (!message.replyTo) return null;
    const reply = store.getMessage(message.replyTo);
    if (!reply || reply.channelId !== message.channelId) return { id: message.replyTo, deleted: true };
    const look = reply.system ? reply : identity(reply.ownerEmail);
    return { id: reply.id, deleted: false, username: reply.system ? reply.username ?? null : username(reply.ownerEmail),
      handle: reply.system ? null : handleOf(reply.ownerEmail), text: reply.text ?? null, image: reply.image ?? null,
      color: look.color ?? null, avatar: look.avatar ?? null, isToken: !!look.isToken, verified: !!look.verified,
      redVerified: !!look.redVerified,
      ...(hasBlock(viewer, reply.ownerEmail) ? { authorBlocked: true, username: "blocked", avatar: null,
        color: "var(--muted)", isToken: false, verified: false, redVerified: false } : {}) };
  }
  function publicMessage(message, viewer) {
    const system = !!message.system;
    const authorBlocked = !system && hasBlock(viewer, message.ownerEmail);
    const look = system ? message : identity(message.ownerEmail);
    return {
      id: message.id,
      privateChannelId: message.channelId,
      username: system ? message.username ?? null : username(message.ownerEmail),
      handle: system ? null : handleOf(message.ownerEmail),
      profileUsername: system ? null : handleOf(message.ownerEmail),
      text: message.text ?? null,
      image: message.image ?? null,
      time: message.time,
      color: look.color ?? null,
      avatar: look.avatar ?? null,
      avatarRing: look.avatarRing ?? null,
      isToken: !!look.isToken,
      verified: !!look.verified,
      redVerified: !!look.redVerified,
      mentions: message.mentions ?? [],
      replyTo: replyFor(message, viewer),
      editedAt: message.editedAt,
      pinned: message.pinnedAt != null,
      reactions: system ? [] : reactionsFor(message.id, viewer),
      system,
      via: message.via ?? null,
      mine: message.ownerEmail === viewer,
      authorBlocked,
      ...(authorBlocked ? { avatar: null, avatarRing: null, color: null, isToken: false, verified: false, redVerified: false } : {}),
    };
  }
  function post(channelId, email, payload) {
    const message = store.addMessage({ id: newId(), channelId, ownerEmail: email, time: now(), payload });
    for (const member of store.listMembers(channelId)) {
      emitMember(member.email, "pcMessage", publicMessage(message, member.email), channelId);
      if (member.email === email) continue;
      if (viewing(member.email, channelId)) store.markRead(channelId, member.email, message.time);
      else updateList(member.email);
    }
    return message;
  }
  const systemLine = (channelId, email, text) => post(channelId, email, { system: true, text });
  function broadcastTyping(channelId, email, typing) {
    const payload = { privateChannelId: channelId, username: username(email), typing };
    for (const member of store.listMembers(channelId)) {
      if (member.email === email || hasBlock(member.email, email)) continue;
      emitMember(member.email, "pcTyping", payload, channelId, socket => socket.currentPrivate === channelId);
    }
  }
  function stopTyping(socket) {
    const channelId = socket.pcTypingIn;
    if (!channelId) return;
    socket.pcTypingIn = null;
    broadcastTyping(channelId, socket.userEmail, false);
  }
  function clearCurrent(socket) {
    stopTyping(socket);
    socket.currentPrivate = null;
  }

  function membership(email, channelId) {
    if (typeof channelId !== "string") fail("channel not found", 404);
    const channel = store.getChannel(channelId);
    const member = channel && store.getMember(channelId, email);
    if (!member) fail("channel not found", 404);
    return { channel, rank: member.rank };
  }
  function account(name) {
    if (typeof name !== "string" || !name || name.length > 80) fail("invalid account", 400);
    const email = getEmailByHandle(name);
    if (!email) fail("no account with that username", 404);
    return email;
  }
  function blockedByMembers(channelId, email) {
    return store.listMembers(channelId).some(member => hasBlock(member.email, email) || hasBlock(email, member.email));
  }
  function refusal(channelId, email) {
    if (store.getMember(channelId, email)) return "already a member";
    if (store.findInvite(channelId, email)) return "already invited";
    if (isBanned(email) || blockedByMembers(channelId, email)) return "unavailable";
    if (!allowsInvites(email)) return "doesn't accept invites";
    return null;
  }
  function summary(channelId, email) {
    return listFor(email).channels.find(c => c.id === channelId);
  }

  function evict(channelId, email) {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.userEmail !== email && getSession(socket.appSessionId)?.email !== email) continue;
      socket.leave(room(channelId));
      if (socket.currentPrivate === channelId) clearCurrent(socket);
    }
    emitMember(email, "pcRemoved", { channelId });
    updateList(email);
  }
  function dropChannel(channelId, email) {
    const invitees = store.invitesForChannel(channelId).map(invite => invite.inviteeEmail);
    store.deleteChannel(channelId);
    deps.audit?.(email, "private.delete", channelId);
    for (const invitee of invitees) updateList(invitee);
  }
  function depart(channelId, email, reason, actorEmail = email) {
    const member = store.getMember(channelId, email);
    if (!member) return;
    store.removeMember(channelId, email);
    for (const sent of store.invitesForChannel(channelId).filter(found => found.inviterEmail === email)) {
      store.deleteInvite(sent.id);
      updateList(sent.inviteeEmail);
    }
    const remaining = store.listMembers(channelId);
    if (!remaining.length) {
      dropChannel(channelId, email);
      evict(channelId, email);
      return;
    }
    systemLine(channelId, actorEmail, reason === "removed" ? `${username(actorEmail)} removed ${username(email)}` : `${username(email)} left`);
    let successor = null;
    if (member.rank === "creator") {
      successor = store.nextCreator(channelId, email);
      store.updateChannel(channelId, { creatorEmail: successor });
      store.setRank(channelId, successor, "creator", now());
      systemLine(channelId, successor, `${username(successor)} is now the creator`);
    }
    evict(channelId, email);
    if (successor) updateList(successor);
    membersChanged(channelId);
  }

  function create(email, payload) {
    const name = channelName(payload.name);
    const limit = staffRoles.includes(getRole(email)) ? 20 : 5;
    if (store.countCreated(email) >= limit) fail(`you can have up to ${limit} private channels`);
    const channel = store.createChannel({ id: newId(), name, creatorEmail: email, now: now() });
    deps.audit?.(email, "private.create", channel.id);
    for (const socket of liveSockets(email)) socket.join(room(channel.id));
    updateList(email);
    return { channel: summary(channel.id, email) };
  }

  function invite(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    if (!canDo(channel, rank, "invite")) fail("you can't invite people to this channel");
    const invitee = account(payload.username);
    const reason = refusal(channel.id, invitee);
    if (reason) fail(reason, reason.startsWith("already") ? 409 : 403);
    if (store.seatCount(channel.id) >= maxSeats) fail("this channel is full");
    if (store.pendingSentCount(email) >= maxPendingSent) fail("you have too many pending invites");
    const created = store.createInvite({ id: newId(), channelId: channel.id, inviteeEmail: invitee, inviterEmail: email, now: now() });
    systemLine(channel.id, email, `${username(email)} invited ${username(invitee)}`);
    updateList(invitee);
    membersChanged(channel.id);
    return { inviteId: created.id };
  }

  function inviteSearch(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    if (!canDo(channel, rank, "invite")) fail("you can't invite people to this channel");
    if (typeof payload.query !== "string" || payload.query.length > 80) fail("invalid search", 400);
    const query = payload.query.trim();
    if (!query) return { results: [] };
    const exact = getEmailByHandle(query);
    const matches = deps.searchHandles ? deps.searchHandles(query, 10)
      : exact ? [{ username: username(exact), handle: handleOf(exact), email: exact }] : [];
    return { results: matches.slice(0, 10).map(match => {
      const reason = refusal(channel.id, match.email);
      return { username: match.username, handle: match.handle, available: !reason, reason };
    }) };
  }

  function findInvite(inviteId) {
    if (typeof inviteId !== "string") fail("invite not found", 404);
    const found = store.getInvite(inviteId);
    if (!found) fail("invite not found", 404);
    return found;
  }

  function cancelInvite(email, payload) {
    const found = findInvite(payload.inviteId);
    const member = store.getMember(found.channelId, email);
    if (!member) fail("invite not found", 404);
    if (!isManager(member.rank) && found.inviterEmail !== email) fail("you can't cancel this invite");
    store.deleteInvite(found.id);
    updateList(found.inviteeEmail);
    membersChanged(found.channelId);
    return {};
  }

  function respond(email, payload) {
    const found = findInvite(payload.inviteId);
    if (found.inviteeEmail !== email) fail("invite not found", 404);
    if (typeof payload.accept !== "boolean") fail("invalid response", 400);
    store.deleteInvite(found.id);
    const settle = () => {
      updateList(email);
      updateList(found.inviterEmail);
      membersChanged(found.channelId);
    };
    if (payload.accept) {
      if (isBanned(email) || blockedByMembers(found.channelId, email)) {
        settle();
        fail("unavailable");
      }
      if (!store.getMember(found.channelId, email)) {
        store.addMember(found.channelId, email, "member", now());
        systemLine(found.channelId, email, `${username(email)} joined`);
      }
      for (const socket of liveSockets(email)) socket.join(room(found.channelId));
    }
    settle();
    return {};
  }

  function remove(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    if (!isManager(rank)) fail("you can't remove people from this channel");
    const target = account(payload.username);
    const member = store.getMember(channel.id, target);
    if (!member) fail("not a member of this channel", 404);
    if (member.rank !== "member") fail("only plain members can be removed; the creator must demote a manager first");
    depart(channel.id, target, "removed", email);
    return {};
  }

  function setManager(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    if (rank !== "creator") fail("only the creator can change managers");
    if (typeof payload.manager !== "boolean") fail("invalid manager change", 400);
    const target = account(payload.username);
    const member = store.getMember(channel.id, target);
    if (!member) fail("not a member of this channel", 404);
    if (member.rank === "creator") fail("the creator is always in charge", 400);
    const next = payload.manager ? "manager" : "member";
    if (member.rank === next) return {};
    store.setRank(channel.id, target, next, now());
    systemLine(channel.id, email, `${username(target)} ${payload.manager ? "is now a manager" : "is no longer a manager"}`);
    updateList(target);
    membersChanged(channel.id);
    return {};
  }

  function update(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    const fields = {};
    if (payload.name !== undefined) {
      if (!isManager(rank)) fail("only managers can rename the channel");
      fields.name = channelName(payload.name);
    }
    if (payload.topic !== undefined) {
      if (!canDo(channel, rank, "topic")) fail("you can't change the topic");
      if (payload.topic !== null && typeof payload.topic !== "string") fail("invalid topic", 400);
      const topic = (payload.topic ?? "").replace(/\s+/g, " ").trim();
      if (topic.length > maxTopicLength) fail(`topics can be up to ${maxTopicLength} characters`, 400);
      fields.topic = topic || null;
    }
    if (payload.permissions !== undefined) {
      if (!isManager(rank)) fail("only managers can change permissions");
      const permissions = payload.permissions;
      if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) fail("invalid permissions", 400);
      for (const [key, value] of Object.entries(permissions)) {
        if (!permissionKeys[key] || !permissionValues.includes(value)) fail("invalid permissions", 400);
        fields[permissionKeys[key]] = value;
      }
    }
    if (!Object.keys(fields).length) return {};
    store.updateChannel(channel.id, fields);
    if (fields.name !== undefined && fields.name !== channel.name) {
      systemLine(channel.id, email, `${username(email)} renamed the channel to ${fields.name}`);
    }
    if (fields.name !== undefined || fields.topic !== undefined) {
      for (const member of store.listMembers(channel.id)) updateList(member.email);
    }
    membersChanged(channel.id);
    return {};
  }

  function leave(email, payload) {
    const { channel } = membership(email, payload.channelId);
    depart(channel.id, email, "left");
    return {};
  }

  function destroy(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    if (rank !== "creator") fail("only the creator can delete the channel");
    const members = store.listMembers(channel.id).map(member => member.email);
    dropChannel(channel.id, email);
    for (const member of members) evict(channel.id, member);
    return {};
  }

  function members(email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    return {
      members: store.listMembers(channel.id).map(member => {
        const profile = identity(member.email);
        return { username: profile.username, handle: profile.handle ?? null, avatar: profile.avatar, avatarRing: profile.avatarRing, color: profile.color, rank: member.rank, joinedAt: member.joinedAt,
          promotedAt: member.promotedAt };
      }),
      invites: store.invitesForChannel(channel.id).map(found => ({ id: found.id, username: username(found.inviteeEmail),
        handle: handleOf(found.inviteeEmail),
        inviter: username(found.inviterEmail), mine: found.inviterEmail === email, createdAt: found.createdAt })),
      rank,
      permissions: { invite: channel.invitePerm, topic: channel.topicPerm, pin: channel.pinPerm },
    };
  }

  function liveMessage(email, messageId) {
    const message = typeof messageId === "string" ? store.getMessage(messageId) : null;
    if (!message || message.system || !store.getMember(message.channelId, email)) fail("message not found", 404);
    return { message, ...membership(email, message.channelId) };
  }
  function postingCheck(email) {
    const blocked = deps.postingError(email, getRole(email));
    if (blocked) fail(blocked);
  }
  function mentionsIn(text, channelId) {
    const names = new Set();
    for (const [, name] of (text || "").matchAll(/@([a-zA-Z0-9_-]+)/g)) {
      const email = getEmailByHandle(name);
      if (email && store.getMember(channelId, email)) names.add(handleOf(email));
    }
    return [...names];
  }

  function open(socket, email, payload) {
    const { channel, rank } = membership(email, payload.channelId);
    deps.leaveChannel(socket);
    deps.stopDmTyping(socket);
    stopTyping(socket);
    socket.currentDm = null;
    socket.currentPrivate = channel.id;
    socket.join(room(channel.id));
    const history = store.history(channel.id);
    if (history.length) store.markRead(channel.id, email, history.at(-1).time);
    updateList(email);
    return { channel: summary(channel.id, email), rank, messages: history.map(message => publicMessage(message, email)),
      pins: store.pinned(channel.id).map(message => publicMessage(message, email)) };
  }

  function send(email, payload, { via = null } = {}) {
    const { channel } = membership(email, payload.channelId);
    postingCheck(email);
    const text = payload.text ?? "";
    const image = payload.image ?? null;
    if (typeof text !== "string") fail("message must be text", 400);
    if (image !== null && typeof image !== "string") fail("invalid media", 400);
    deps.validateContent(text, image);
    if (text.startsWith("/")) fail("commands are unavailable in private channels", 400);
    if (!text.trim() && !image) fail("message is empty", 400);
    let replyTo = null;
    if (payload.replyTo != null) {
      if (typeof payload.replyTo !== "string") fail("invalid reply", 400);
      const reply = store.getMessage(payload.replyTo);
      if (!reply || reply.channelId !== channel.id) fail("reply must be in this channel", 400);
      replyTo = reply.id;
    }
    deps.consumeCooldown(email);
    const profile = identity(email);
    const message = post(channel.id, email, { username: profile.username, color: profile.color, avatar: profile.avatar,
      isToken: profile.isToken, verified: profile.verified, redVerified: profile.redVerified,
      text: text || null, image, replyTo, mentions: mentionsIn(text, channel.id), via });
    return { messageId: message.id };
  }

  function edit(email, payload) {
    const { message } = liveMessage(email, payload.messageId);
    if (message.ownerEmail !== email) fail("you can only edit your own messages");
    postingCheck(email);
    if (typeof payload.text !== "string") fail("message must be text", 400);
    if (!payload.text.trim() && !message.image) fail("message is empty", 400);
    deps.validateContent(payload.text, null);
    store.editMessage(message.id, payload.text.trim() ? payload.text : null, now());
    const updated = store.getMessage(message.id);
    emitMembers(message.channelId, "pcMessageEdited", () => ({ privateChannelId: message.channelId, messageId: message.id,
      text: updated.text, editedAt: updated.editedAt }));
    return {};
  }

  function emitPins(channelId) {
    const pinned = store.pinned(channelId);
    emitMembers(channelId, "pcPins", viewer => ({ privateChannelId: channelId,
      pins: pinned.map(message => publicMessage(message, viewer)) }));
  }

  function del(email, payload) {
    const { message, rank } = liveMessage(email, payload.messageId);
    if (message.ownerEmail !== email && !isManager(rank)) fail("you can only delete your own messages");
    store.deleteMessage(message.id);
    emitMembers(message.channelId, "pcMessageDeleted", () => ({ privateChannelId: message.channelId, messageId: message.id }));
    if (message.pinnedAt != null) emitPins(message.channelId);
    for (const member of store.listMembers(message.channelId)) {
      if (member.email !== message.ownerEmail) updateList(member.email);
    }
    return {};
  }

  function pin(email, payload) {
    const { message, channel, rank } = liveMessage(email, payload.messageId);
    if (!canDo(channel, rank, "pin")) fail("you can't pin messages in this channel");
    if (typeof payload.pinned !== "boolean") fail("invalid pin request", 400);
    if ((message.pinnedAt != null) === payload.pinned) return {};
    store.setPinned(message.id, payload.pinned ? now() : null);
    emitPins(channel.id);
    return {};
  }

  function react(email, payload) {
    const { message } = liveMessage(email, payload.messageId);
    if (!deps.isValidReactionEmoji(payload.emoji)) fail("use a single emoji or an existing :custom: emoji", 400);
    postingCheck(email);
    if (hasBlock(email, message.ownerEmail) || hasBlock(message.ownerEmail, email)) fail("message not found", 404);
    const result = store.toggleReaction(message.id, email, payload.emoji, deps.maxReactions);
    if (result === "limit") fail(`a message can have up to ${deps.maxReactions} different reactions`, 400);
    emitMembers(message.channelId, "pcReactions", viewer => ({ privateChannelId: message.channelId, messageId: message.id,
      reactions: reactionsFor(message.id, viewer) }));
    return {};
  }

  function read(email, payload) {
    const { channel } = membership(email, payload.channelId);
    if (!Number.isSafeInteger(payload.time) || payload.time < 0) fail("invalid read position", 400);
    store.markRead(channel.id, email, Math.min(payload.time, now()));
    updateList(email);
    return {};
  }

  function typing(socket, email, payload) {
    const { channel } = membership(email, payload.channelId);
    if (socket.currentPrivate !== channel.id || typeof payload.typing !== "boolean") fail("invalid typing request", 400);
    if (!payload.typing) {
      stopTyping(socket);
      return {};
    }
    postingCheck(email);
    if (deps.invisible?.(email)) return {};
    socket.pcTypingIn = channel.id;
    broadcastTyping(channel.id, email, true);
    return {};
  }

  function socketActor(socket) {
    const session = getSession(socket.appSessionId);
    if (!session || session.email !== socket.userEmail) fail("session expired", 401);
    if (deps.sessionAllowed && !deps.sessionAllowed(session)) fail("session expired", 401);
    if (isBanned(session.email)) fail("banned");
    return session.email;
  }

  function joinRooms(socket) {
    const email = socketActor(socket);
    for (const channelId of store.channelIdsOf(email)) socket.join(room(channelId));
    emitMember(email, "pcList", listFor(email), null, found => found === socket);
  }

  function attach(socket) {
    const on = (event, handler) => socket.on(event, (payload = {}, ack) => {
      if (typeof ack !== "function") return;
      try {
        const email = socketActor(socket);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail("invalid request", 400);
        if (!deps.checkRateLimit(email, "pc-action", 150, 60_000)) fail("slow down", 429);
        ack({ success: true, ...handler(email, payload) });
      } catch (error) {
        ack({ success: false, error: error.statusCode ? error.message : "could not complete private channel action" });
      }
    });
    const events = { pcCreate: create, pcSend: (email, payload) => send(email, payload), pcEdit: edit, pcDelete: del,
      pcPin: pin, pcReact: react, pcRead: read, pcInvite: invite, pcInviteSearch: inviteSearch,
      pcInviteCancel: cancelInvite, pcInviteRespond: respond, pcRemove: remove, pcSetManager: setManager,
      pcUpdate: update, pcLeave: leave, pcDestroy: destroy, pcMembers: members,
      pcOpen: (email, payload) => open(socket, email, payload),
      pcTyping: (email, payload) => typing(socket, email, payload) };
    for (const [event, handler] of Object.entries(events)) on(event, handler);
    socket.on("disconnect", () => stopTyping(socket));
  }

  function removeEverywhere(email) {
    for (const found of store.invitesFor(email)) {
      store.deleteInvite(found.id);
      updateList(found.inviterEmail);
      membersChanged(found.channelId);
    }
    for (const channelId of store.channelIdsOf(email)) depart(channelId, email, "banned");
    updateList(email);
  }

  function reportEvidence(user, messageId) {
    if (deps.sessionAllowed && !deps.sessionAllowed(user)) fail("session expired", 401);
    const { message, channel } = liveMessage(user.email, messageId);
    if (message.ownerEmail === user.email) fail("you cannot report your own message", 400);
    return { targetKey: message.id, targetEmail: message.ownerEmail, targetUsername: message.username,
      snapshot: { messageId: message.id, authorUsername: message.username, text: message.text ?? null,
        image: message.image ?? null, time: message.time, channelName: channel.name } };
  }

  function exportFor(email) {
    const channels = store.listForMember(email);
    const names = new Map(channels.map(channel => [channel.id, channel.name]));
    return {
      privateChannels: channels.map(channel => ({ name: channel.name, rank: channel.rank })),
      privateMessages: store.ownMessages(email).filter(message => !message.system)
        .map(message => ({ id: message.id, channelName: names.get(message.channelId) ?? null, sentAt: message.time,
          text: message.text ?? null, image: message.image ?? null })),
    };
  }

  function refreshOpen(email) {
    for (const socket of liveSockets(email)) {
      const channelId = socket.currentPrivate;
      if (!channelId || !store.getMember(channelId, email)) continue;
      socket.emit("pcHistory", { privateChannelId: channelId,
        messages: store.history(channelId).map(message => publicMessage(message, email)),
        pins: store.pinned(channelId).map(message => publicMessage(message, email)) });
    }
  }

  const api = {
    list: email => listFor(email).channels,
    history: (email, channelId) => {
      const { channel } = membership(email, channelId);
      return store.history(channel.id).map(message => publicMessage(message, email));
    },
    send: (email, payload, options) => send(email, payload, options),
  };

  function contextFor(email, messageId) {
    const message = store.getMessage(messageId);
    if (!message || !store.getMember(message.channelId, email)) return null;
    const messages = store.around(messageId).map(found => publicMessage(found, email));
    return messages.length ? { privateChannelId: message.channelId, messages } : null;
  }

  return {
    attach,
    joinRooms,
    clearCurrent,
    refreshOpen,
    actions: { create, invite, inviteSearch, cancelInvite, respond, remove, setManager, update, leave, destroy, members,
      open, send, edit, del, pin, react, read, typing },
    emitMember,
    removeEverywhere,
    reportEvidence,
    exportFor,
    contextFor,
    api,
  };
}
