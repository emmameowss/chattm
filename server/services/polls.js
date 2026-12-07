import { io } from "../context.js";
import { dmStore, getStoredUsername, getMessageById, getPoll, endPoll, getRole, setPollVote } from "../db/index.js";
import { actionError } from "../lib/errors.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { recordStaffAction } from "./audit.js";
import { channelPostingError } from "./channels.js";
import { chatMuted } from "./chat-state.js";
import { isMuted, validateMessageContent, consumeMessageCooldown, checkSlowmode, markSlowmode, deliverChannelMessage } from "./messages.js";

export function summarizePoll(poll, email, authorEmail) {
  const counts = poll.options.map(() => 0);
  const voters = poll.options.map(() => []);
  let myVote = null;
  for (const vote of poll.votes) {
    if (!(vote.position in counts)) continue;
    counts[vote.position]++;
    if (vote.email === email) myVote = vote.position;
    if (poll.anonymous || voters[vote.position].length >= 20) continue;
    if (vote.email !== email && (dmStore.hasBlock(email, vote.email) || dmStore.hasBlock(vote.email, email))) continue;
    voters[vote.position].push(getStoredUsername(vote.email) || "deleted user");
  }
  return {
    anonymous: poll.anonymous,
    endsAt: poll.endsAt,
    ended: poll.endedAt != null || poll.endsAt <= Date.now(),
    total: counts.reduce((a, b) => a + b, 0),
    myVote,
    mine: !!authorEmail && authorEmail === email,
    options: poll.options.map((option, i) => ({
      position: option.position,
      text: option.text,
      count: counts[i],
      ...(poll.anonymous ? {} : { voters: voters[i] }),
    })),
  };
}

const POLL_DURATIONS = [3600000, 86400000, 259200000, 604800000];

const pollTimers = new Map();

function emitPollUpdate(messageId) {
  const message = getMessageById(messageId);
  const poll = message && getPoll(messageId);
  if (!poll) return;
  for (const s of io.sockets.sockets.values()) {
    if (s.currentDm || s.currentChannel !== message.channel) continue;
    if (message.ownerEmail && dmStore.hasBlock(s.userEmail, message.ownerEmail)) continue;
    s.emit("pollUpdate", { messageId, poll: summarizePoll(poll, s.userEmail, message.ownerEmail) });
  }
}

export function schedulePollEnd(messageId, endsAt) {
  clearTimeout(pollTimers.get(messageId));
  pollTimers.set(messageId, setTimeout(() => {
    pollTimers.delete(messageId);
    if (endPoll(messageId, Date.now())) emitPollUpdate(messageId);
  }, Math.max(0, endsAt - Date.now())));
}

function cleanPollFields(payload) {
  const question = typeof payload.question === "string" ? payload.question.trim() : "";
  if (!question) throw actionError("a poll needs a question");
  if (question.length > 200) throw actionError("questions can be up to 200 characters");
  if (!Array.isArray(payload.options)) throw actionError("a poll needs 2 to 10 options");
  const options = payload.options.map((o) => (typeof o === "string" ? o.trim() : "")).filter(Boolean);
  if (options.length < 2 || options.length > 10 || options.length !== payload.options.length) throw actionError("a poll needs 2 to 10 options");
  if (options.some((o) => o.length > 80)) throw actionError("options can be up to 80 characters");
  if (options.some((o) => /https?:\/\/|\/dm\/files\//i.test(o))) throw actionError("options can't contain links");
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw actionError("options must be different");
  if (!POLL_DURATIONS.includes(payload.duration)) throw actionError("choose when the poll ends");
  return { question, options, duration: payload.duration, anonymous: payload.anonymous === true };
}

export async function createPollAs(socket, payload) {
  if (socket.currentDm || !socket.currentChannel) throw actionError("polls can only be posted in channels");
  const destination = socket.currentChannel;
  if (payload.channel !== destination) throw actionError("channel changed; please try again");
  const email = socket.userEmail;
  const role = getRole(email);
  if (isMuted(email) && role !== "owner") throw actionError("you can't post while muted", 403);
  const fields = cleanPollFields(payload);
  try {
    validateMessageContent(fields.question, null);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 400);
  }
  if (!checkRateLimit(email, "create-poll", 5, 60_000)) throw actionError("you're making polls too fast, slow down", 429);
  try {
    consumeMessageCooldown(email);
  } catch (error) {
    throw actionError(error.message, error.statusCode || 429);
  }
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) throw actionError("chat is currently muted", 403);
  const blocked = channelPostingError(destination, role);
  if (blocked) throw actionError(blocked, 403);
  try {
    checkSlowmode(email, destination);
  } catch (error) {
    socket.emit("slowmodeWait", error.retryAfter);
    throw actionError(error.message, 429);
  }
  markSlowmode(email, destination);
  const endsAt = Date.now() + fields.duration;
  const stored = await deliverChannelMessage(
    { email, username: socket.username, role },
    { text: fields.question },
    destination,
    { poll: { anonymous: fields.anonymous, endsAt, options: fields.options } },
  );
  schedulePollEnd(stored.id, endsAt);
  return stored;
}

function pollForAction(socket, messageId) {
  const message = typeof messageId === "string" && messageId.length <= 80 ? getMessageById(messageId) : null;
  const poll = message && getPoll(messageId);
  if (!poll || socket.currentDm || message.channel !== socket.currentChannel) throw actionError("poll not found", 404);
  return { message, poll };
}

export function votePollAs(socket, payload) {
  const email = socket.userEmail;
  const role = getRole(email);
  const { message, poll } = pollForAction(socket, payload.messageId);
  if (poll.endedAt != null || poll.endsAt <= Date.now()) throw actionError("this poll has ended");
  if (isMuted(email) && role !== "owner") throw actionError("you can't vote while muted", 403);
  if (chatMuted && !["mod", "admin", "owner"].includes(role)) throw actionError("chat is muted", 403);
  if (message.ownerEmail && (dmStore.hasBlock(email, message.ownerEmail) || dmStore.hasBlock(message.ownerEmail, email))) {
    throw actionError("poll not found", 404);
  }
  const position = payload.position;
  if (position !== null && !poll.options.some((o) => o.position === position)) throw actionError("choose an option");
  if (!checkRateLimit(email, "poll-vote", 30, 60_000)) throw actionError("you're voting too fast, slow down", 429);
  setPollVote(message.id, email, position);
  emitPollUpdate(message.id);
}

export function endPollAs(socket, payload) {
  const email = socket.userEmail;
  const { message, poll } = pollForAction(socket, payload.messageId);
  const staff = ["mod", "admin", "owner"].includes(getRole(email));
  if (message.ownerEmail !== email && !staff) throw actionError("only the author or staff can end this poll", 403);
  if (poll.endedAt != null || poll.endsAt <= Date.now()) throw actionError("this poll has ended");
  if (!endPoll(message.id, Date.now())) throw actionError("this poll has ended");
  clearTimeout(pollTimers.get(message.id));
  pollTimers.delete(message.id);
  if (message.ownerEmail !== email) recordStaffAction(socket, "endpoll", { target: message.id });
  emitPollUpdate(message.id);
}
