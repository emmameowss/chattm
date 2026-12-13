import { setLastSeen, getCustomEmoji, listChannels, getKeywords, getPreferences, isVerified, isRedVerified, getUserSettings, getMute, getColor, deleteColor, getStoredUsername, getHandleRecord, ensureHandle, getAvatar, getProfileData, getVerificationNotifications, channelSummariesFor } from "../db/index.js";
import { isBlockedColor } from "../lib/colors.js";
import { getClientIp } from "../lib/http.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { channelTopics, channelSettings } from "../services/channels.js";
import { chatMuted, status } from "../services/chat-state.js";
import { directMessages, privateChannels } from "../services/instances.js";
import { channelHistoryFor, isMuted } from "../services/messages.js";
import { isInvisible, roomOf, emitOnlineUserCount, emitUserList } from "../services/presence.js";
import { refreshDmProfiles } from "../services/profiles.js";
import { attachProfileHandlers } from "./handlers/profile.js";
import { attachBadgeHandlers } from "./handlers/badges.js";
import { attachSettingsHandlers } from "./handlers/settings.js";
import { attachChatHandlers } from "./handlers/chat.js";
import { attachChannelHandlers } from "./handlers/channels.js";

export function handleConnection(socket) {
  socket.userIP = getClientIp(socket.handshake);
  console.log(`${socket.userEmail} connected`);
  if (!isInvisible(socket.userEmail)) setLastSeen(socket.userEmail);
  // everyone starts in the default channel
  socket.currentChannel = "main";
  socket.join(roomOf("main"));
  // send emoji map before history so shortcodes render correctly
  socket.emit("emoji", getCustomEmoji());
  socket.emit(
    "channels",
    listChannels().map((c) => c.name),
  );
  socket.emit("channelSummaries", channelSummariesFor(socket.userEmail));
  socket.emit("channelTopics", channelTopics());
  socket.emit("channelSettings", channelSettings());
  socket.keywords = getKeywords(socket.userEmail);
  socket.emit("keywords", socket.keywords);
  socket.emit("preferences", getPreferences(socket.userEmail));
  // strip ownerEmail before sending history to client
  socket.emit(
    "history",
    channelHistoryFor(socket.currentChannel, socket.userEmail),
  );
  socket.emit("init", {
    verified: isVerified(socket.userEmail),
    redVerified: isRedVerified(socket.userEmail),
    isOwner: ["owner"].includes(socket.userRole),
    role: socket.userRole ?? 'user',
    badgeDisplay: getUserSettings(socket.userEmail).badgeDisplay,
    chatMuted,
    currentChannel: socket.currentChannel,
    uMuted: isMuted(socket.userEmail) ? getMute(socket.userEmail) : null,
    color: getColor(socket.userEmail),
  });
  if (status) socket.emit("status", status);
  // check blocked colors on connect
  const currentColor = getColor(socket.userEmail);
  if (currentColor && isBlockedColor(currentColor)) {
    deleteColor(socket.userEmail);
  }
  const saved = getStoredUsername(socket.userEmail);
  if (saved) socket.username = saved;
  const handleRecord = getHandleRecord(socket.userEmail) ?? (saved ? { handle: ensureHandle(socket.userEmail, saved), confirmed: 0 } : null);
  socket.handle = handleRecord?.handle ?? null;
  socket.handleConfirmed = !!handleRecord?.confirmed;
  socket.emit("savedHandle", { handle: socket.handle, confirmed: socket.handleConfirmed });
  socket.emit("savedUsername", saved);
  emitOnlineUserCount();
  socket.cachedAvatar = getAvatar(socket.userEmail);
  socket.cachedColor = getColor(socket.userEmail);
  socket.cachedVerified = isVerified(socket.userEmail);
  socket.cachedRedVerified = isRedVerified(socket.userEmail);
  socket.cachedStatus = getProfileData(socket.userEmail).status ?? "online";
  socket.emit("savedAvatar", socket.cachedAvatar);
  socket.emit("savedProfile", getProfileData(socket.userEmail));
  socket.emit("verificationNotifications", getVerificationNotifications(socket.userEmail));
  directMessages.attach(socket);
  privateChannels.attach(socket);
  try {
    privateChannels.joinRooms(socket);
  } catch (error) {
    if (!error.statusCode) console.error("private channel rooms failed:", error);
  }
  refreshDmProfiles();
  emitUserList();
  const ackHandler = (event, handler) => socket.on(event, async (payload, ack) => {
    if (typeof ack !== "function") return;
    try {
      if (!checkRateLimit(socket.userEmail, `account-${event}`, 30, 60_000)) throw Object.assign(new Error("slow down"), { expose: true });
      ack({ success: true, ...(await handler(payload && typeof payload === "object" ? payload : {})) });
    } catch (error) {
      if (!error.expose) console.error(`${event} failed:`, error);
      ack({ success: false, error: error.expose ? error.message : "something went wrong; try again" });
    }
  });
  const accountError = message => Object.assign(new Error(message), { expose: true });

  attachProfileHandlers(socket);
  attachBadgeHandlers(socket, ackHandler);
  attachSettingsHandlers(socket, ackHandler, accountError);
  attachChatHandlers(socket, ackHandler, accountError);
  attachChannelHandlers(socket, ackHandler, accountError);
}
