import { randomUUID } from "crypto";
import { appendFile } from "fs/promises";
import { io } from "../context.js";
import { getMute, deleteMute, dmStore, getPoll, getMessageById, getColor, getAvatar, isVerified, isRedVerified, addPollMessage, addMessage, getRole, getStoredUsername, channelExists, getMessageReactions, toggleReaction, deleteMessage, editMessageText, getPinnedMessages, setMessagePinned, getHistory, getChannelSlowmode } from "../db/index.js";
import { actionError } from "../lib/errors.js";
import { normalizeHandle } from "../lib/handles.js";
import { containsBlockedLink, isBlockedImageUrl } from "../lib/media.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { isValidReactionEmoji, MAX_REACTION_EMOJI } from "../lib/validation.js";
import { userIdentity } from "./auth.js";
import { channelPostingError } from "./channels.js";
import { chatMuted } from "./chat-state.js";
import { summarizePoll } from "./polls.js";
import { roomOf } from "./presence.js";

const msgcooldown = 1000;

export const lastmessage = {};

const MAX_MESSAGE_LENGTH = 2000

export function isMuted(email) {
  const m = getMute(email);
  if (!m) return false;
  if (m.until && Date.now() > m.until) {
    deleteMute(email);
    return false;
  }
  return true;
}

export function summarizeReactions(reactions, email) {
  const groups = new Map();
  for (const reaction of reactions || []) {
    if (reaction.email !== email && dmStore.hasBlock(email, reaction.email)) continue;
    let group = groups.get(reaction.emoji);
    if (!group) {
      group = { emoji: reaction.emoji, count: 0, users: [], me: false };
      groups.set(reaction.emoji, group);
    }
    group.count++;
    if (group.users.length < 20) group.users.push(reaction.username);
    if (reaction.email === email) group.me = true;
  }
  return [...groups.values()];
}

export function authorLook(email) {
  const { avatar, avatarRing, color, isToken, verified, redVerified } = userIdentity(email);
  return { avatar, avatarRing, color, isToken, verified, redVerified };
}

export function channelMessageFor(message, email) {
  if (message.ownerEmail && dmStore.hasBlock(email, message.ownerEmail)) return null;
  const { ownerEmail, ...result } = message;
  if (ownerEmail && !result.system) Object.assign(result, authorLook(ownerEmail));
  result.reactions = summarizeReactions(message.reactions, email);
  const poll = getPoll(message.id);
  if (poll) result.poll = summarizePoll(poll, email, message.ownerEmail);
  if (result.replyTo) {
    const original = getMessageById(result.replyTo.id);
    if (original?.ownerEmail && dmStore.hasBlock(email, original.ownerEmail)) {
      result.replyTo = { id: result.replyTo.id, authorBlocked: true, username: "blocked", hidden: true };
    } else if (original?.ownerEmail && !original.system) {
      result.replyTo = { ...result.replyTo, ...authorLook(original.ownerEmail), poll: !!getPoll(original.id) };
    }
  }
  return result;
}

export function postingError(email, role) {
  if (isMuted(email) && role !== "owner") {
    const mute = getMute(email);
    return `you are muted${mute.until ? " until " + new Date(mute.until).toLocaleString() : ""} - reason: ${mute.reason}`;
  }
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) return "chat is currently muted";
  return null;
}

function mentionsFor(text, channel) {
  const roomIds = io.sockets.adapter.rooms.get(roomOf(channel)) ?? new Set();
  const onlineHandles = new Set([...roomIds]
    .map((id) => io.sockets.sockets.get(id)?.handle)
    .filter(Boolean));
  return [
    ...new Set(
      [...(text || "").matchAll(/@([a-zA-Z0-9_-]+)/g)]
        .map((m) => normalizeHandle(m[1]))
        .filter((h) => onlineHandles.has(h)),
    ),
  ];
}

export async function deliverChannelMessage(sender, data, destination, { via = null, poll = null } = {}) {
  const timestamp = new Date().toISOString();
  const logText = (poll ? "[poll] " : "") + String(data.text || "[image]").replace(/[\r\n]+/g, " ");
  await appendFile(
    "messages.log",
    `${timestamp}: ${sender.email} (${sender.username})${via ? ` [${via}]` : ""}: ${logText}\n`,
  );
  const replyTo =
    typeof data.replyTo === "string" && getMessageById(data.replyTo)?.channel === destination
      ? data.replyTo
      : null;
  const message = {
    text: typeof data.text === "string" ? data.text : null,
    image: typeof data.image === "string" ? data.image : null,
    id: randomUUID(),
    ownerEmail: sender.email,
    username: sender.username,
    time: Date.now(),
    channel: destination,
    isToken: sender.role === "owner",
    color: getColor(sender.email) ?? null,
    avatar: getAvatar(sender.email) ?? null,
    verified: isVerified(sender.email),
    redVerified: isRedVerified(sender.email),
    replyTo,
    via,
  };
  message.mentions = mentionsFor(data.text, destination);
  if (poll) addPollMessage(message, poll);
  else addMessage(message);
  const stored = getMessageById(message.id);
  const searchable = (stored.text ?? "").replace(/\s+/g, " ").toLowerCase();
  for (const recipient of io.sockets.sockets.values()) {
    if (recipient.currentChannel !== destination) {
      if (recipient.userEmail && recipient.userEmail !== sender.email && !dmStore.hasBlock(recipient.userEmail, sender.email)) {
        recipient.emit("channelActivity", destination);
        recipient.emit("channelPreview", {
          channel: destination,
          message: { id: stored.id, username: stored.username, text: stored.text, image: stored.image, time: stored.time },
        });
        if (recipient.currentChannel && recipient.keywords?.some((keyword) => searchable.includes(keyword.toLowerCase()))) {
          recipient.emit("keywordMessage", channelMessageFor(stored, recipient.userEmail));
        }
      }
      continue;
    }
    const publicMessage = channelMessageFor(stored, recipient.userEmail);
    if (publicMessage) recipient.emit("message", publicMessage);
  }
  return stored;
}

export async function postChannelMessageAs(email, { channel, text, replyTo = null }, { via = null } = {}) {
  const role = getRole(email);
  const username = getStoredUsername(email);
  if (!username) throw actionError("set up your chat™ username on the web first", 403);
  if (typeof channel !== "string" || !channelExists(channel)) throw actionError("channel not found", 404);
  const blocked = postingError(email, role) || channelPostingError(channel, role);
  if (blocked) throw actionError(blocked, 403);
  if (typeof text !== "string" || !text.trim()) throw actionError("message is empty");
  if (text.startsWith("/")) throw actionError("slash commands can't be sent from here");
  try {
    validateMessageContent(text, null);
    consumeMessageCooldown(email);
    consumeSlowmode(email, channel);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 400);
  }
  return deliverChannelMessage({ email, username, role }, { text, replyTo }, channel, { via });
}

export function reactToMessage(email, role, { messageId, emoji, mode = "toggle", channel = null }) {
  if (typeof messageId !== "string" || messageId.length > 80) throw actionError("message not found", 404);
  if (!isValidReactionEmoji(emoji)) throw actionError("use a single emoji or an existing :custom: emoji");
  if (!checkRateLimit(email, "reaction", 40, 60_000)) throw actionError("you're reacting too fast, slow down", 429);
  if (isMuted(email) && role !== "owner") throw actionError("you can't react while muted", 403);
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) throw actionError("chat is muted", 403);
  const message = getMessageById(messageId);
  if (!message || message.system || (channel && message.channel !== channel)) throw actionError("message not found", 404);
  if (message.ownerEmail && (dmStore.hasBlock(email, message.ownerEmail) || dmStore.hasBlock(message.ownerEmail, email))) {
    throw actionError("message not found", 404);
  }
  const already = getMessageReactions(messageId).some((r) => r.email === email && r.emoji === emoji);
  if ((mode === "add" && already) || (mode === "remove" && !already)) return already ? "added" : "removed";
  const result = toggleReaction(messageId, emoji, email, MAX_REACTION_EMOJI);
  if (result === "limit") throw actionError(`a message can have up to ${MAX_REACTION_EMOJI} different reactions`);
  const reactions = getMessageReactions(messageId);
  for (const s of io.sockets.sockets.values()) {
    if (s.currentDm || s.currentChannel !== message.channel) continue;
    if (message.ownerEmail && dmStore.hasBlock(s.userEmail, message.ownerEmail)) continue;
    s.emit("reactionUpdate", { messageId, reactions: summarizeReactions(reactions, s.userEmail) });
  }
  return result;
}

export function deleteChannelMessageAs(actorEmail, messageId) {
  const message = typeof messageId === "string" ? getMessageById(messageId) : null;
  if (!message || message.system) throw actionError("message not found", 404);
  const isAuthor = message.ownerEmail === actorEmail;
  if (!isAuthor && !["mod", "admin", "owner"].includes(getRole(actorEmail))) {
    throw actionError("you can only delete your own messages", 403);
  }
  deleteMessage(message.id);
  io.to(roomOf(message.channel)).emit("messageDeleted", message.id);
  return { message, isAuthor };
}

export const PIN_ROLES = ["mod", "admin", "owner"];

function broadcastMessageUpdate(message) {
  for (const s of io.sockets.sockets.values()) {
    if (s.currentDm || s.currentChannel !== message.channel) continue;
    const visible = channelMessageFor(message, s.userEmail);
    if (visible) s.emit("messageUpdated", visible);
  }
}

export function editChannelMessageAs(email, messageId, text, { channel = null } = {}) {
  const message = typeof messageId === "string" ? getMessageById(messageId) : null;
  if (!message || message.system || (channel && message.channel !== channel)) throw actionError("message not found", 404);
  if (message.ownerEmail !== email) throw actionError("you can only edit your own messages", 403);
  if (getPoll(message.id)) throw actionError("polls can't be edited");
  const role = getRole(email);
  const blocked = postingError(email, role) || channelPostingError(message.channel, role);
  if (blocked) throw actionError(blocked, 403);
  if (typeof text !== "string") throw actionError("message must be text");
  if (!text.trim() && !message.image) throw actionError("message is empty");
  if (text === (message.text ?? "")) return message;
  if (!checkRateLimit(email, "edit-message", 20, 60_000)) throw actionError("you're editing too fast, slow down", 429);
  try {
    validateMessageContent(text, null);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 400);
  }
  editMessageText(message.id, text.trim() ? text : null, mentionsFor(text, message.channel), email);
  appendFile("messages.log",
    `${new Date().toISOString()}: ${email} (${message.username}) [edit ${message.id}]: ${text.replace(/[\r\n]+/g, " ")}\n`,
  ).catch((error) => console.error("failed to log message edit:", error));
  const updated = getMessageById(message.id);
  broadcastMessageUpdate(updated);
  return updated;
}

export function setMessagePinnedAs(email, messageId, pinned, { channel = null } = {}) {
  if (!PIN_ROLES.includes(getRole(email))) throw actionError("only moderators can pin messages", 403);
  const message = typeof messageId === "string" ? getMessageById(messageId) : null;
  if (!message || message.system || (channel && message.channel !== channel)) throw actionError("message not found", 404);
  if (message.pinned === !!pinned) return message;
  if (pinned) {
    for (const previous of getPinnedMessages(message.channel)) {
      setMessagePinned(previous.id, null);
      broadcastMessageUpdate(getMessageById(previous.id));
    }
  }
  setMessagePinned(message.id, pinned ? email : null);
  const updated = getMessageById(message.id);
  broadcastMessageUpdate(updated);
  io.to(roomOf(message.channel)).emit("pinsChanged", message.channel);
  return updated;
}

export function channelHistoryFor(channel, email) {
  return getHistory(channel).map(message => channelMessageFor(message, email)).filter(Boolean);
}

export function validateMessageContent(text, image) {
  const invalid = message => { throw Object.assign(new Error(message), { statusCode: 400 }); };
  if (typeof text !== "string") invalid("message must be text");
  if (text.length > MAX_MESSAGE_LENGTH) invalid(`message is too long (max ${MAX_MESSAGE_LENGTH} characters)`);
  if (image != null && typeof image !== "string") invalid("invalid media");
  if (containsBlockedLink(text) || isBlockedImageUrl(image)) {
    invalid("media links from unapproved sites aren't allowed, please use the direct upload function or an approved site");
  }
}

export function consumeMessageCooldown(email) {
  const role = getRole(email);
  const bypass = ["mod", "admin", "owner"].includes(role) || isRedVerified(email);
  const now = Date.now();
  if (!bypass && lastmessage[email] && now - lastmessage[email] < msgcooldown) {
    throw Object.assign(new Error("slow down"), { statusCode: 429 });
  }
  lastmessage[email] = now;
}

export const SLOWMODE_VALUES = [0, 5, 10, 30, 60, 300, 900];

const slowmodeUntil = new Map();

function skipsSlowmode(email) {
  return ["mod", "admin", "owner"].includes(getRole(email));
}

export function checkSlowmode(email, channel) {
  if (skipsSlowmode(email)) return;
  const key = `${channel}\n${email}`;
  const remaining = (slowmodeUntil.get(key) ?? 0) - Date.now();
  if (remaining <= 0) {
    slowmodeUntil.delete(key);
    return;
  }
  const retryAfter = Math.ceil(remaining / 1000);
  throw Object.assign(new Error(`you can send again in ${retryAfter}s`), { statusCode: 429, retryAfter });
}

export function markSlowmode(email, channel) {
  const seconds = getChannelSlowmode(channel);
  if (!seconds || skipsSlowmode(email)) return;
  slowmodeUntil.set(`${channel}\n${email}`, Date.now() + seconds * 1000);
}

function consumeSlowmode(email, channel) {
  checkSlowmode(email, channel);
  markSlowmode(email, channel);
}

function mcpMessage(message, email) {
  return {
    id: message.id,
    channel: message.channel,
    author: message.ownerEmail === email ? `${message.username} (you)` : message.username,
    sent_at: new Date(message.time).toISOString(),
    text: message.text ?? "",
    image: message.image ?? null,
    reply_to: (typeof message.reply_to === "string" ? message.reply_to : message.replyTo?.id) ?? null,
    sent_through_mcp: message.via === "mcp",
    edited: (message.edited_at ?? message.editedAt) != null,
  };
}

export function visibleChannelMessages(rows, email) {
  return rows
    .map((row) => ({ ...row, ownerEmail: row.owner_email ?? row.ownerEmail ?? null }))
    .filter((row) => !row.ownerEmail || !dmStore.hasBlock(email, row.ownerEmail))
    .map((row) => {
      const reactions = summarizeReactions(getMessageReactions(row.id), email)
        .map(({ emoji, count, me }) => ({ emoji, count, reacted_by_you: me }));
      return { ...mcpMessage(row, email), ...(reactions.length ? { reactions } : {}) };
    });
}
