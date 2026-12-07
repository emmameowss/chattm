import { listChannels, getChannelPosting } from "../db/index.js";
import { PIN_ROLES } from "./messages.js";
import { roomOf, emitUserList } from "./presence.js";

export const MAX_TOPIC_LENGTH = 200;

export function channelTopics() {
  return Object.fromEntries(listChannels().map((c) => [c.name, c.topic]));
}

export function channelSettings() {
  return Object.fromEntries(listChannels().map((c) => [c.name, { posting: c.posting, slowmode: c.slowmode }]));
}

export function channelPostingError(channel, role) {
  if (PIN_ROLES.includes(role) || getChannelPosting(channel) !== "staff") return null;
  return `only staff can post in #${channel}`;
}

export function leavePublicChannel(socket) {
  const previous = socket.currentChannel;
  if (previous) {
    socket.to(roomOf(previous)).emit("stopTyping", socket.username);
    socket.leave(roomOf(previous));
    socket.currentChannel = null;
    emitUserList(previous);
  }
}
