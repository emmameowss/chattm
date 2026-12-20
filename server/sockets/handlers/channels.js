import { io } from "../../context.js";
import { channelExists, getRole, listChannels, setChannelTopic, createChannel, db, deleteChannel, renameChannel, setChannelOrder, getChannelPosting, setChannelPosting, getChannelSlowmode, setChannelSlowmode, channelSummariesFor, markChannelRead, getHistoryBefore } from "../../db/index.js";
import { checkRateLimit } from "../../lib/rate-limit.js";
import { recordStaffAction } from "../../services/audit.js";
import { MAX_TOPIC_LENGTH, channelTopics, channelSettings, leavePublicChannel } from "../../services/channels.js";
import { directMessages, privateChannels } from "../../services/instances.js";
import { channelHistoryFor, channelMessageFor, PIN_ROLES, SLOWMODE_VALUES } from "../../services/messages.js";
import { roomOf, emitUserList, emitToUser } from "../../services/presence.js";

function markRead(email, channel) {
  markChannelRead(email, channel);
  emitToUser(email, "channelSummaries", channelSummariesFor(email));
}

export function attachChannelHandlers(socket, ackHandler, accountError) {
  socket.on("leaveView", (scope) => {
    if (scope === "channel" && !socket.currentDm && !socket.currentPrivate) leavePublicChannel(socket);
    else if (scope === "private") privateChannels.clearCurrent(socket);
    else if (scope === "dm") {
      directMessages.stopTyping(socket);
      socket.currentDm = null;
    }
  });

  ackHandler("getChannelSummaries", () => ({ summaries: channelSummariesFor(socket.userEmail) }));

  ackHandler("markChannelRead", ({ channel }) => {
    if (typeof channel !== "string" || !channelExists(channel)) throw accountError("channel not found");
    markRead(socket.userEmail, channel);
    return {};
  });

  ackHandler("getOlderMessages", ({ channel, before }) => {
    if (typeof channel !== "string" || !channelExists(channel)) throw accountError("channel not found");
    if (!Number.isFinite(before)) throw accountError("invalid request");
    return {
      messages: getHistoryBefore(channel, before).map((message) => channelMessageFor(message, socket.userEmail)).filter(Boolean),
    };
  });

  socket.on("switchChannel", (name) => {
    if (typeof name !== "string" || !channelExists(name)) return;
    const prev = socket.currentChannel;
    if (prev === name && !socket.currentDm && !socket.currentPrivate) {
      socket.emit("history", channelHistoryFor(name, socket.userEmail));
      socket.emit("switchedChannel", name);
      markRead(socket.userEmail, name);
      return;
    }
    directMessages.stopTyping(socket);
    privateChannels.clearCurrent(socket);
    socket.currentDm = null;
    if (prev) {
      socket.to(roomOf(prev)).emit("stopTyping", socket.username);
      socket.leave(roomOf(prev));
    }
    socket.join(roomOf(name));
    socket.currentChannel = name;
    socket.emit(
      "history",
      channelHistoryFor(name, socket.userEmail),
    );
    socket.emit("switchedChannel", name);
    markRead(socket.userEmail, name);
    emitUserList();
  });

  socket.on("setChannelTopic", (payload) => {
    if (!payload || typeof payload !== "object") return;
    const channel = typeof payload.channel === "string" ? payload.channel : "";
    if (!PIN_ROLES.includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "channeltopic", { target: channel.slice(0, 80) || null, outcome: "denied" });
      socket.emit("commandError", "only moderators can change the channel topic", "error");
      return;
    }
    if (!channelExists(channel)) return socket.emit("commandError", "channel not found", "error");
    if (typeof payload.topic !== "string" && payload.topic !== null) return;
    const topic = (payload.topic ?? "").replace(/\s+/g, " ").trim();
    if (topic.length > MAX_TOPIC_LENGTH) {
      return socket.emit("commandError", `topics can be up to ${MAX_TOPIC_LENGTH} characters`, "error");
    }
    if (!checkRateLimit(socket.userEmail, "channel-topic", 10, 60_000)) {
      return socket.emit("commandError", "you're changing topics too fast, slow down", "error");
    }
    const previous = listChannels().find((c) => c.name === channel)?.topic ?? null;
    setChannelTopic(channel, topic || null);
    recordStaffAction(socket, "channeltopic", { target: channel, details: { previousTopic: previous, topic: topic || null } });
    io.emit("channelTopics", channelTopics());
  });

  socket.on("createChannel", (rawName) => {
    if (!['owner'].includes(socket.userRole)) {
      recordStaffAction(socket, "createchannel", { target: String(rawName ?? "").slice(0, 80), outcome: "denied" });
      return;
    }
    const name = String(rawName ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-");
    if (!/^[a-z0-9-]{1,24}$/.test(name)) {
      recordStaffAction(socket, "createchannel", { target: name || null, outcome: "failed", details: { failure: "invalid channel name" } });
      return socket.emit(
        "commandError",
        "invalid channel name (use a-z, 0-9, - ; max 24)",
        'error'
      );
    }
    if (channelExists(name)) {
      recordStaffAction(socket, "createchannel", { target: name, outcome: "failed", details: { failure: "channel already exists" } });
      return socket.emit("commandError", "channel already exists", 'error');
    }
    createChannel(name, socket.userEmail);
    recordStaffAction(socket, "createchannel", { target: name });
    io.emit(
      "channels",
      listChannels().map((c) => c.name),
    );
  });

  socket.on("deleteChannel", (rawName) => {
    if (!["owner"].includes(socket.userRole)) {
      recordStaffAction(socket, "deletechannel", { target: String(rawName ?? "").slice(0, 80), outcome: "denied" });
      return;
    }
    const name = String(rawName ?? "")
      .trim()
      .toLowerCase();
    if (name === "main") {
      recordStaffAction(socket, "deletechannel", { target: name, outcome: "failed", details: { failure: "the main channel cannot be deleted" } });
      return socket.emit("commandError", "the main channel cannot be deleted", 'error');
    }
    if (!channelExists(name)) {
      recordStaffAction(socket, "deletechannel", { target: name || null, outcome: "failed", details: { failure: "channel not found" } });
      return;
    }
    const messagesRemoved = db.prepare("SELECT COUNT(*) AS count FROM messages WHERE channel = ?").get(name).count;
    deleteChannel(name);
    recordStaffAction(socket, "deletechannel", { target: name, details: { messagesRemoved } });
    // move anyone viewing the deleted channel back to main
    for (const [, s] of io.sockets.sockets) {
      if (s.currentChannel !== name) continue;
      privateChannels.clearCurrent(s);
      s.leave(roomOf(name));
      s.join(roomOf("main"));
      s.currentChannel = "main";
      s.emit(
        "history",
        channelHistoryFor("main", s.userEmail),
      );
      s.emit("switchedChannel", "main");
    }
    io.emit(
      "channels",
      listChannels().map((c) => c.name),
    );
    emitUserList("main");
  });

  socket.on("renameChannel", (payload) => {
    const from = typeof payload?.from === "string" ? payload.from : "";
    if (getRole(socket.userEmail) !== "owner") {
      recordStaffAction(socket, "renamechannel", { target: from.slice(0, 80) || null, outcome: "denied" });
      return socket.emit("commandError", "only the owner can rename channels", "error");
    }
    const to = String(payload?.to ?? "").trim().toLowerCase().replace(/\s+/g, "-");
    const fail = (failure) => {
      recordStaffAction(socket, "renamechannel", { target: from.slice(0, 80) || null, outcome: "failed", details: { failure, to: to.slice(0, 80) } });
      socket.emit("commandError", failure, "error");
    };
    if (from === "main") return fail("the main channel cannot be renamed");
    if (!channelExists(from)) return fail("channel not found");
    if (!/^[a-z0-9-]{1,24}$/.test(to)) return fail("invalid channel name (use a-z, 0-9, - ; max 24)");
    if (to === from) return;
    if (channelExists(to)) return fail("a channel with that name already exists");
    renameChannel(from, to);
    for (const s of io.sockets.sockets.values()) {
      if (s.currentChannel !== from) continue;
      s.leave(roomOf(from));
      s.join(roomOf(to));
      s.currentChannel = to;
    }
    recordStaffAction(socket, "renamechannel", { target: to, details: { from, to } });
    io.emit("channelRenamed", { from, to });
    io.emit("channels", listChannels().map((c) => c.name));
    io.emit("channelTopics", channelTopics());
    io.emit("channelSettings", channelSettings());
  });

  socket.on("reorderChannels", (payload) => {
    if (!["admin", "owner"].includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "reorderchannels", { outcome: "denied" });
      return socket.emit("commandError", "only admins can reorder channels", "error");
    }
    const order = Array.isArray(payload?.order) ? payload.order : null;
    const previous = listChannels().map((c) => c.name);
    if (
      !order ||
      order.length !== previous.length ||
      new Set(order).size !== order.length ||
      !order.every((name) => typeof name === "string" && previous.includes(name))
    ) {
      socket.emit("channels", previous);
      return socket.emit("commandError", "the channel list changed, try again", "error");
    }
    if (order.every((name, index) => name === previous[index])) return;
    if (!checkRateLimit(socket.userEmail, "channel-reorder", 30, 60_000)) {
      socket.emit("channels", previous);
      return socket.emit("commandError", "you're reordering channels too fast, slow down", "error");
    }
    setChannelOrder(order);
    recordStaffAction(socket, "reorderchannels", { details: { previous, order } });
    io.emit("channels", order);
  });

  socket.on("setChannelPosting", (payload) => {
    const channel = typeof payload?.channel === "string" ? payload.channel : "";
    if (!["admin", "owner"].includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "channelposting", { target: channel.slice(0, 80) || null, outcome: "denied" });
      return socket.emit("commandError", "only admins can change who can post", "error");
    }
    if (!channelExists(channel)) return socket.emit("commandError", "channel not found", "error");
    const posting = payload.posting === "staff" || payload.posting === "everyone" ? payload.posting : null;
    if (!posting) return;
    const previous = getChannelPosting(channel);
    if (previous === posting) return;
    setChannelPosting(channel, posting);
    recordStaffAction(socket, "channelposting", { target: channel, details: { previous, posting } });
    io.emit("channelSettings", channelSettings());
  });

  socket.on("setChannelSlowmode", (payload) => {
    const channel = typeof payload?.channel === "string" ? payload.channel : "";
    if (!["mod", "admin", "owner"].includes(getRole(socket.userEmail))) {
      recordStaffAction(socket, "channelslowmode", { target: channel.slice(0, 80) || null, outcome: "denied" });
      return socket.emit("commandError", "only mods can change slowmode", "error");
    }
    if (!channelExists(channel)) return socket.emit("commandError", "channel not found", "error");
    const seconds = SLOWMODE_VALUES.includes(payload.seconds) ? payload.seconds : null;
    if (seconds === null) return;
    const previous = getChannelSlowmode(channel);
    if (previous === seconds) return;
    setChannelSlowmode(channel, seconds);
    recordStaffAction(socket, "channelslowmode", { target: channel, details: { previous, seconds } });
    io.emit("channelSettings", channelSettings());
  });
}
