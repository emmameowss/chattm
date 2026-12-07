import { adminSecurity, io } from "../../context.js";
import { getMessageById, channelExists, getMessagesAround, getSession, getRole, dmStore, deleteMessage, searchMessages, getPinnedMessages, getMute } from "../../db/index.js";
import { checkRateLimit } from "../../lib/rate-limit.js";
import { recordStaffAction } from "../../services/audit.js";
import { channelPostingError } from "../../services/channels.js";
import { chatMuted } from "../../services/chat-state.js";
import { buildAdminUserList, adminModerationFlags, paginateAdminUsers } from "../../services/clerk.js";
import { privateChannels } from "../../services/instances.js";
import { channelMessageFor, channelHistoryFor, editChannelMessageAs, setMessagePinnedAs, reactToMessage, isMuted, validateMessageContent, consumeMessageCooldown, checkSlowmode, markSlowmode, deliverChannelMessage } from "../../services/messages.js";
import { createPollAs, votePollAs, endPollAs } from "../../services/polls.js";
import { buildUserList, isInvisible, roomOf, emitOnlineUserCount, emitUserList } from "../../services/presence.js";
import { refreshDmProfiles } from "../../services/profiles.js";
import { commands, staffCommandTarget } from "../commands.js";

export function attachChatHandlers(socket, ackHandler, accountError) {
  ackHandler("getMessageContext", ({ messageId }) => {
    const target = typeof messageId === "string" ? getMessageById(messageId) : null;
    if (!target) {
      const context = typeof messageId === "string" ? privateChannels.contextFor(socket.userEmail, messageId) : null;
      if (!context) throw accountError("message not found");
      return context;
    }
    if (!channelExists(target.channel) || !channelMessageFor(target, socket.userEmail)) throw accountError("message not found");
    return {
      channel: target.channel,
      messages: getMessagesAround(messageId).map((message) => channelMessageFor(message, socket.userEmail)).filter(Boolean),
    };
  });

  ackHandler("getLatestMessages", () => ({ messages: channelHistoryFor(socket.currentChannel, socket.userEmail) }));

  socket.on("getAdminUsers", async (request = {}) => {
    if (!["admin", "owner"].includes(socket.userRole ?? "user")) return;
    const appSessionId = socket.appSessionId;
    const appUser = getSession(appSessionId);
    if (!appUser || !["admin", "owner"].includes(getRole(appUser.email)) ||
        !(await adminSecurity.check(appSessionId, appUser)).allowed) {
      socket.emit("commandError", "two-factor authentication is required for admin access");
      return;
    }
    const filters = request && typeof request === "object" && !Array.isArray(request) ? request : {};
    let users;
    let partial = false;
    try {
      users = await buildAdminUserList();
    } catch (e) {
      console.error("failed to load admin user list:", e);
      users = adminModerationFlags(buildUserList(null, true));
      partial = true;
    }
    socket.emit("adminUserlist", { ...paginateAdminUsers(users, filters), partial });
    socket.emit('adminIdentity', { email: socket.userEmail, role: getRole(socket.userEmail) });
    socket.emit('uRole', getRole(socket.userEmail));
  });

  socket.on("typing", () => {
    if (!socket.username || socket.currentDm || isInvisible(socket.userEmail)) return;
    for (const recipient of io.sockets.sockets.values()) {
      if (recipient !== socket && recipient.currentChannel === socket.currentChannel &&
          !dmStore.hasBlock(recipient.userEmail, socket.userEmail)) recipient.emit("typing", socket.username);
    }
  });

  socket.on("stopTyping", () => {
    if (socket.currentDm) return;
    socket
      .to(roomOf(socket.currentChannel))
      .emit("stopTyping", socket.username);
  });

  socket.on("userActive", () => {
    if (socket.username && !socket.hasJoined) {
      socket.hasJoined = true;
    }
  });

  socket.on("disconnect", () => {
    refreshDmProfiles();
    emitOnlineUserCount();
    emitUserList(socket.currentChannel);
  });

  socket.on("deleteMessage", (messageId) => {
    if (socket.currentDm || !socket.currentChannel) return;
    const msg = typeof messageId === "string" ? getMessageById(messageId) : null;
    if (!msg || msg.channel !== socket.currentChannel) {
      if (["mod", "admin", "owner"].includes(socket.userRole)) {
        recordStaffAction(socket, "deletemessage", {
          target: "message",
          outcome: "failed",
          details: { channel: socket.currentChannel, failure: "message not found" },
        });
      }
      return;
    }

    const isOwnerOfMsg = msg.ownerEmail === socket.userEmail;
    const isAdmin = ['mod', 'admin', 'owner'].includes(socket.userRole);

    if (!isOwnerOfMsg && !isAdmin) {
      recordStaffAction(socket, "deletemessage", {
        target: msg.ownerEmail || null,
        outcome: "denied",
        details: { channel: socket.currentChannel },
      });
      socket.emit("commandError", "you can only delete your own messages", 'error');
      return;
    }
    deleteMessage(messageId);
    if (!isOwnerOfMsg) {
      recordStaffAction(socket, "deletemessage", {
        target: msg.ownerEmail || null,
        details: { channel: socket.currentChannel, messageId },
      });
    }
    io.to(roomOf(socket.currentChannel)).emit("messageDeleted", messageId);
  });

  socket.on("editMessage", (payload) => {
    if (socket.currentDm || !socket.currentChannel || !payload || typeof payload !== "object") return;
    try {
      editChannelMessageAs(socket.userEmail, payload.messageId, payload.text, { channel: socket.currentChannel });
    } catch (error) {
      if (!error.expose) console.error("edit message failed:", error);
      socket.emit("commandError", error.expose ? error.message : "couldn't edit that message", "error");
    }
  });

  socket.on("setPinned", (payload) => {
    if (socket.currentDm || !socket.currentChannel || !payload || typeof payload !== "object") return;
    const command = payload.pinned ? "pinmessage" : "unpinmessage";
    try {
      const message = setMessagePinnedAs(socket.userEmail, payload.messageId, !!payload.pinned, { channel: socket.currentChannel });
      recordStaffAction(socket, command, {
        target: message.ownerEmail || null,
        details: { channel: message.channel, messageId: message.id },
      });
    } catch (error) {
      if (!error.expose) console.error("pin message failed:", error);
      if (error.statusCode === 403) {
        recordStaffAction(socket, command, { target: "message", outcome: "denied", details: { channel: socket.currentChannel } });
      }
      socket.emit("commandError", error.expose ? error.message : "couldn't update pins", "error");
    }
  });

  socket.on("searchMessages", (payload, ack) => {
    if (typeof ack !== "function") return;
    if (!payload || typeof payload !== "object" || typeof payload.query !== "string") return ack({ error: "invalid search" });
    const query = payload.query.trim();
    if (query.length < 2 || query.length > 100) return ack({ error: "search for 2 to 100 characters" });
    const channel = typeof payload.channel === "string" ? payload.channel : null;
    if (channel && !channelExists(channel)) return ack({ error: "channel not found" });
    if (!checkRateLimit(socket.userEmail, "search", 40, 60_000)) return ack({ error: "you're searching too fast, slow down" });
    const results = searchMessages(query, { channel, limit: 30, viewerEmail: socket.userEmail })
      .map((row) => getMessageById(row.id))
      .filter(Boolean)
      .map((message) => channelMessageFor(message, socket.userEmail))
      .filter(Boolean)
      .map(({ reactions, replyTo, mentions, ...message }) => message);
    ack({ query, results });
  });

  socket.on("getPins", () => {
    if (socket.currentDm || !socket.currentChannel) return;
    const channel = socket.currentChannel;
    socket.emit("pins", {
      channel,
      messages: getPinnedMessages(channel).map((message) => channelMessageFor(message, socket.userEmail)).filter(Boolean),
    });
  });

  socket.on("createPoll", async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (!payload || typeof payload !== "object") return reply({ error: "couldn't create that poll" });
    try {
      await createPollAs(socket, payload);
      reply({ ok: true });
    } catch (error) {
      if (!error.expose) console.error("create poll failed:", error);
      reply({ error: error.expose ? error.message : "couldn't create that poll" });
    }
  });

  socket.on("votePoll", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (!payload || typeof payload !== "object") return reply({ error: "poll not found" });
    try {
      votePollAs(socket, payload);
      reply({ ok: true });
    } catch (error) {
      if (!error.expose) console.error("vote poll failed:", error);
      reply({ error: error.expose ? error.message : "couldn't save your vote" });
    }
  });

  socket.on("endPoll", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (!payload || typeof payload !== "object") return reply({ error: "poll not found" });
    try {
      endPollAs(socket, payload);
      reply({ ok: true });
    } catch (error) {
      if (!error.expose) console.error("end poll failed:", error);
      reply({ error: error.expose ? error.message : "couldn't end that poll" });
    }
  });

  socket.on("toggleReaction", (payload) => {
    if (socket.currentDm || !socket.currentChannel || !payload || typeof payload !== "object") return;
    try {
      reactToMessage(socket.userEmail, socket.userRole, {
        messageId: payload.messageId,
        emoji: payload.emoji,
        channel: socket.currentChannel,
      });
    } catch (error) {
      if (error.statusCode === 404) return;
      socket.emit("commandError", error.message, /different reactions/.test(error.message) ? "info" : "error");
    }
  });

  socket.on("message", async (data) => {
    if (socket.currentDm || !socket.currentChannel || !data || typeof data !== "object") return;
    const destination = socket.currentChannel;
    if (data.channel !== undefined && data.channel !== destination) {
      socket.emit("commandError", "channel changed; please resend your message", "error");
      return;
    }
    // check if muted
    if (
      isMuted(socket.userEmail) &&
      socket.userRole !== "owner"
    ) {
      const m = getMute(socket.userEmail);
      socket.emit(
        "commandError",
        `you are muted${m.until ? " until " + new Date(m.until).toLocaleString() : ""} - reason: ${m.reason}`,
        'error',
      );
      return;
    }

    try {
      validateMessageContent(data.text ?? "", data.image);
      consumeMessageCooldown(socket.userEmail);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
      return;
    }

    if (chatMuted && !["mod", "admin", "owner"].includes(socket.userRole)) {
      socket.emit("showE", "chat is currently muted");
      return;
    }

    const raw = data.text ?? "";
    if (raw.startsWith("/")) {
      const sp = raw.indexOf(" ");
      const name = sp === -1 ? raw : raw.slice(0, sp);
      const rest = sp === -1 ? "" : raw.slice(sp + 1).trim();
      const cmd = commands[name];
      // todo: improve this, preferrably make it fetch some kind of admin flag/metadata from clerk account
      if (cmd) {
        const roleValues = { user: 0, mod: 1, admin: 2, owner: 3 };
        if (cmd.minRole && (roleValues[socket.userRole] ?? 0) < roleValues[cmd.minRole]) {
          const auditName = name.slice(1);
          recordStaffAction(socket, auditName, {
            target: staffCommandTarget(auditName, rest),
            outcome: "denied",
          });
          socket.emit('commandError', "you don't have permission to use this command", 'error');
          return;
        }
        await cmd.run(socket, rest, data);
        return;
      }
    }

    const channelBlocked = channelPostingError(destination, getRole(socket.userEmail));
    if (channelBlocked) {
      socket.emit("commandError", channelBlocked, "error");
      return;
    }

    try {
      checkSlowmode(socket.userEmail, destination);
    } catch (error) {
      socket.emit("slowmodeWait", error.retryAfter);
      socket.emit("commandError", error.message, "error");
      return;
    }

    markSlowmode(socket.userEmail, destination);
    await deliverChannelMessage(
      { email: socket.userEmail, username: socket.username, role: socket.userRole },
      data,
      destination,
    );
  });
}
