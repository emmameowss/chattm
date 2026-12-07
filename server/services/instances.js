import { io, s3, clerk } from "../context.js";
import { dmStore, getSession, getRole, isBanned, getEmailByHandle, getReportById, getUserSettings, isVerified, isRedVerified, getProfileData, pcStore, searchHandles, addActionLog, getStoredUsername, setUserSettings, getMcpConnection, recordMcpUse, getHandle, getColor, listChannels, channelExists, getMessageById, getChannelMessages, searchMessages, getMute, getBanReason, isHidden, getReports, updateReportStatus, addReportNote } from "../db/index.js";
import { actionError } from "../lib/errors.js";
import { normalizeHandle } from "../lib/handles.js";
import { canViewProfile } from "../lib/profile.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { isValidReactionEmoji, MAX_REACTION_EMOJI } from "../lib/validation.js";
import { recordReportAction } from "./audit.js";
import { getRequestUser, sessionAllowed, isClerkSessionActive, userIdentity } from "./auth.js";
import { leavePublicChannel } from "./channels.js";
import { createDmService } from "./dm.js";
import { createMcpService } from "./mcp.js";
import { isMuted, validateMessageContent, consumeMessageCooldown, channelHistoryFor, postingError, summarizeReactions, postChannelMessageAs, reactToMessage, deleteChannelMessageAs, editChannelMessageAs, visibleChannelMessages } from "./messages.js";
import { muteUser, unmuteUser, kickUser, banUser, unbanUser, setUserHidden } from "./moderation.js";
import { isInvisible, forEachUserSocket, emitUserList, buildUserList } from "./presence.js";
import { createPrivateChannelService } from "./private-channels.js";
import { renameUser, updateProfileAs, applyStatus, applyNameColor, setHandleAs } from "./profiles.js";

export const directMessages = createDmService({
  store: dmStore, io, getSession, getRequestUser, getRole, isBanned, isMuted, invisible: isInvisible,
  getEmailByHandle, checkRateLimit, validateContent: validateMessageContent,
  consumeCooldown: consumeMessageCooldown, s3, getReportById,
  privateBucket: () => process.env.AWS_S3_PRIVATE_BUCKET && process.env.AWS_S3_PRIVATE_BUCKET !== process.env.AWS_S3_BUCKET
    ? process.env.AWS_S3_PRIVATE_BUCKET : null,
  sessionAllowed,
  ensureSessionActive: user => !user.clerkSessionId || isClerkSessionActive(user.clerkSessionId),
  canMessage: (from, to) => {
    const { dmPrivacy } = getUserSettings(to);
    if (dmPrivacy === "everyone" || ["mod", "admin", "owner"].includes(getRole(from))) return true;
    if (dmPrivacy === "verified") return isVerified(from) || isRedVerified(from);
    return false;
  },
  identity: userIdentity,
  blockChanged(email) {
    const channels = new Set();
    forEachUserSocket(email, socket => {
      if (socket.currentChannel) {
        socket.emit("history", channelHistoryFor(socket.currentChannel, email));
        channels.add(socket.currentChannel);
      }
      socket.emit("blockStateChanged");
    });
    for (const channel of channels) emitUserList(channel);
    privateChannels.refreshOpen(email);
  },
  peerProfile: email => {
    const profile = getProfileData(email);
    return { pronouns: profile.pronouns || "", status: isInvisible(email) ? "offline" : profile.status || "online",
      online: !isInvisible(email) && [...io.sockets.sockets.values()].some(socket => socket.userEmail === email && socket.username) };
  },
  leaveChannel(socket) {
    leavePublicChannel(socket);
    privateChannels.clearCurrent(socket);
  },
});

export const privateChannels = createPrivateChannelService({
  store: pcStore, io, getSession, isBanned, getRole, identity: userIdentity, getEmailByHandle, searchHandles,
  hasBlock: (a, b) => dmStore.hasBlock(a, b),
  allowsInvites: email => getUserSettings(email).allowChannelInvites,
  sessionAllowed, postingError, checkRateLimit, invisible: isInvisible,
  validateContent: validateMessageContent, consumeCooldown: consumeMessageCooldown,
  isValidReactionEmoji, maxReactions: MAX_REACTION_EMOJI, summarizeReactions,
  leaveChannel: leavePublicChannel,
  stopDmTyping: socket => directMessages.stopTyping(socket),
  audit(email, action, channelId) {
    try {
      addActionLog({
        actorEmail: email,
        actorUsername: getStoredUsername(email),
        actorRole: getRole(email),
        action,
        category: "content",
        target: channelId,
        outcome: "success",
        details: {},
      });
    } catch (error) {
      console.error("failed to record private channel action:", error);
    }
  },
});

export const mcpService = createMcpService({
  clerk,
  publishableKey: process.env.CLERK_PUBLISHABLE_KEY,
  secretKey: process.env.CLERK_SECRET_KEY,
  checkRateLimit,
  actions: {
    postChannelMessageAs, reactToMessage, deleteChannelMessageAs, editChannelMessageAs, renameUser, updateProfileAs,
    applyStatus, applyNameColor, muteUser, unmuteUser, kickUser, banUser, unbanUser, setUserHidden,
  },
  data: {
    role: (email) => getRole(email),
    isBanned: (email) => isBanned(email),
    settings: (email) => getUserSettings(email),
    setSettings: (email, change) => setUserSettings(email, change),
    connection: (email, clientId) => getMcpConnection(email, clientId),
    recordUse: (email, clientId, name) => recordMcpUse(email, clientId, name),
    username: (email) => getStoredUsername(email),
    handle: (email) => getHandle(email),
    emailForHandle: (name) => getEmailByHandle(name),
    setHandle: (email, name) => setHandleAs(email, name),
    audit(ctx, action, target, details, outcome = "success") {
      try {
        addActionLog({
          actorEmail: ctx.email,
          actorUsername: getStoredUsername(ctx.email),
          actorRole: getRole(ctx.email),
          action,
          category: action.startsWith("message.") ? "content" : "moderation",
          target,
          outcome,
          details: { source: "MCP", client: ctx.clientName || ctx.clientId, ...details },
        });
      } catch (error) {
        console.error("failed to record MCP action:", error);
      }
    },
    myProfile(email) {
      const profile = getProfileData(email);
      const settings = getUserSettings(email);
      return {
        username: getHandle(email),
        display_name: getStoredUsername(email),
        role: getRole(email),
        verified: isVerified(email),
        red_verified: isRedVerified(email),
        pronouns: profile.pronouns || "",
        bio: profile.bio || "",
        status: profile.status || "online",
        name_color: getColor(email) || "default",
        who_can_message: settings.dmPrivacy,
        show_last_seen: settings.showLastSeen,
      };
    },
    channels: () => listChannels().map((channel) => ({ name: channel.name, topic: channel.topic })),
    readChannel(email, channel, { limit, before }) {
      if (!channelExists(channel)) throw actionError("channel not found", 404);
      const beforeTime = before ? getMessageById(before)?.time ?? null : null;
      if (before && beforeTime === null) throw actionError("before_message_id not found", 404);
      return { channel, messages: visibleChannelMessages(getChannelMessages(channel, { before: beforeTime, limit }), email) };
    },
    search(email, query, { channel, limit }) {
      if (channel && !channelExists(channel)) throw actionError("channel not found", 404);
      return { query, results: visibleChannelMessages(searchMessages(query, { channel: channel ?? null, limit, viewerEmail: email }), email) };
    },
    onlineUsers: (email) => buildUserList(null)
      .filter((user) => user.online && canViewProfile(email, user.email, dmStore.hasBlock))
      .map((user) => ({ username: user.handle, display_name: user.username, status: user.status, role: user.role })),
    userProfile(email, name) {
      const target = getEmailByHandle(name);
      if (!target) throw actionError(`no user called ${name}`, 404);
      if (dmStore.hasBlock(email, target)) return { username: getHandle(target), display_name: getStoredUsername(target), blocked_by_you: true };
      if (!canViewProfile(email, target, dmStore.hasBlock)) return { username: getHandle(target), display_name: getStoredUsername(target), unavailable: true };
      const profile = getProfileData(target);
      const invisible = isInvisible(target);
      const online = !invisible && [...io.sockets.sockets.values()].some((s) => s.userEmail === target && s.username);
      const showLastSeen = target === email || getUserSettings(target).showLastSeen;
      return {
        username: getHandle(target),
        display_name: getStoredUsername(target),
        role: getRole(target),
        verified: isVerified(target),
        red_verified: isRedVerified(target),
        pronouns: profile.pronouns || "",
        bio: profile.bio || "",
        status: invisible ? "offline" : profile.status || "online",
        online,
        last_seen: !online && !invisible && showLastSeen && profile.lastSeen ? new Date(profile.lastSeen).toISOString() : null,
      };
    },
    conversations: (email) => directMessages.api.list(email).map((conversation) => ({
      with: conversation.peer.handle ?? conversation.peer.username,
      unread: conversation.unread,
      blocked_by_you: conversation.blockedByMe,
      messaging_blocked: conversation.blocked,
      last_activity: new Date(conversation.updatedAt).toISOString(),
    })),
    readConversation(email, name) {
      const conversation = directMessages.api.list(email)
        .find((c) => c.peer.handle && c.peer.handle === normalizeHandle(name));
      if (!conversation) throw actionError(`you don't have a conversation with ${name}`, 404);
      return {
        with: conversation.peer.handle ?? conversation.peer.username,
        messages: directMessages.api.history(email, conversation.id).map((message) => ({
          id: message.id,
          author: message.mine ? "you" : message.authorBlocked ? "blocked" : message.handle ? `${message.username} (@${message.handle})` : message.username,
          sent_at: new Date(message.time).toISOString(),
          text: message.authorBlocked ? "" : message.text ?? "",
          image: message.authorBlocked ? null : message.image ?? null,
          reply_to: message.replyTo?.id ?? null,
          sent_through_mcp: message.via === "mcp",
        })),
      };
    },
    sendDirectMessage(email, name, text, replyTo) {
      const existing = directMessages.api.list(email)
        .find((c) => c.peer.handle && c.peer.handle === normalizeHandle(name));
      const conversation = existing || directMessages.api.open(email, name);
      const sent = directMessages.api.send(email, { conversationId: conversation.id, text, replyTo: replyTo ?? null }, { via: "mcp" });
      return { sent: true, to: conversation.peer.handle ?? conversation.peer.username, message_id: sent.messageId };
    },
    listPrivateChannels: (email) => privateChannels.api.list(email).map((channel) => ({
      channel_id: channel.id,
      name: channel.name,
      topic: channel.topic,
      rank: channel.rank,
      unread: channel.unread,
    })),
    readPrivateChannel(email, channelId) {
      const channel = privateChannels.api.list(email).find((c) => c.id === channelId);
      const messages = privateChannels.api.history(email, channelId);
      return {
        channel_id: channelId,
        name: channel?.name ?? null,
        messages: messages.map((message) => ({
          id: message.id,
          author: message.system ? null : message.mine ? "you" : message.authorBlocked ? "blocked" : message.username,
          system: message.system,
          sent_at: new Date(message.time).toISOString(),
          text: message.authorBlocked ? "" : message.text ?? "",
          image: message.authorBlocked ? null : message.image ?? null,
          reply_to: message.replyTo?.id ?? null,
          sent_through_mcp: message.via === "mcp",
          edited: message.editedAt != null,
        })),
      };
    },
    sendPrivateMessage(email, channelId, text, replyTo) {
      const sent = privateChannels.api.send(email, { channelId, text, replyTo: replyTo ?? null }, { via: "mcp" });
      return { sent: true, channel_id: channelId, message_id: sent.messageId };
    },
    moderationInfo(target) {
      const mute = getMute(target);
      const muted = !!mute && (mute.until === null || mute.until > Date.now());
      return {
        username: getHandle(target),
        display_name: getStoredUsername(target),
        role: getRole(target),
        banned: isBanned(target),
        ban_reason: isBanned(target) ? getBanReason(target) : null,
        muted,
        mute_reason: muted ? mute.reason : null,
        muted_until: muted && mute.until ? new Date(mute.until).toISOString() : null,
        hidden: isHidden(target),
        online: [...io.sockets.sockets.values()].some((s) => s.userEmail === target && s.username),
      };
    },
    reports: (options) => getReports({ ...options, pageSize: 50 }),
    report(id) {
      const report = getReportById(id);
      if (!report) throw actionError("report not found", 404);
      return directMessages.staffReport(report);
    },
    setReportStatus(ctx, id, status) {
      const report = getReportById(id);
      if (!report) throw actionError("report not found", 404);
      if (report.status === status) return { report_id: id, status };
      const updated = updateReportStatus(id, status);
      const actionName = status === "open" ? "report.reopen" : status === "resolved" ? "report.resolve" : "report.dismiss";
      recordReportAction({ email: ctx.email }, ctx.role, actionName, report.targetUsername || `report #${id}`, "success",
        { reportId: id, previousStatus: updated.previousStatus, status, source: "MCP", client: ctx.clientName || ctx.clientId });
      return { report_id: id, status };
    },
    addReportNote(ctx, id, note) {
      const report = getReportById(id);
      if (!report) throw actionError("report not found", 404);
      const added = addReportNote(id, {
        actorEmail: ctx.email,
        actorUsername: getStoredUsername(ctx.email) || ctx.email.split("@")[0],
        actorRole: ctx.role,
        note: note.trim(),
      });
      recordReportAction({ email: ctx.email }, ctx.role, "report.note", report.targetUsername || `report #${id}`, "success",
        { reportId: id, noteId: added.id, source: "MCP", client: ctx.clientName || ctx.clientId });
      return { report_id: id, note_id: added.id };
    },
  },
});
