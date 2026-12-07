import "dotenv/config";
import { io, httpServer, PORT } from "./context.js";
import { getHistory, getExpiredMutes, deleteMute, clearExpiredCustomStatuses, listOpenPolls, endPoll } from "./db/index.js";
import { rateLimits } from "./lib/rate-limit.js";
import { clerkSessionCache, CLERK_SESSION_TTL } from "./services/auth.js";
import { syncEmojisFromS3 } from "./services/emoji.js";
import { scheduleMaintenanceEnd } from "./services/maintenance.js";
import { lastmessage } from "./services/messages.js";
import { schedulePollEnd } from "./services/polls.js";
import { announceProfileChange } from "./services/profiles.js";
import { socketGate } from "./sockets/gate.js";
import { handleConnection } from "./sockets/connection.js";
import { handleRequest } from "./routes/index.js";

await syncEmojisFromS3().catch(e => console.log("emoji S3 sync failed:", e.message));

setInterval(
  () => {
    const now = Date.now();
    for (const [k, timestamps] of rateLimits) {
      const fresh = timestamps.filter((t) => now - t < 60 * 60 * 1000);
      if (fresh.length === 0) rateLimits.delete(k);
      else rateLimits.set(k, fresh);
    }
    for (const [email, t] of Object.entries(lastmessage)) {
      if (now - t > 60 * 60 * 1000) delete lastmessage[email];
    }
    for (const [sid, entry] of clerkSessionCache) {
      if (now - entry.checkedAt > CLERK_SESSION_TTL) clerkSessionCache.delete(sid);
    }
  },
  10 * 60 * 1000,
);

console.log(`loaded ${getHistory().length} messages in history`);

setInterval(() => {
  const expired = getExpiredMutes(Date.now());
  for (const email of expired) {
    deleteMute(email);
    for (const [id, s] of io.sockets.sockets) {
      if (s.userEmail === email) {
        s.emit("unmuted");
      }
    }
  }
  if (expired.length) {
    for (const s of io.sockets.sockets.values()) {
      if (["admin", "owner"].includes(s.userRole)) s.emit("adminUsersChanged");
    }
  }
}, 10 * 1000);

setInterval(() => {
  for (const email of clearExpiredCustomStatuses(Date.now())) announceProfileChange(email);
}, 60_000);

io.use(socketGate);

io.on("connection", handleConnection);

for (const { messageId, endsAt } of listOpenPolls()) {
  if (endsAt <= Date.now()) endPoll(messageId, Date.now());
  else schedulePollEnd(messageId, endsAt);
}

httpServer.on("request", handleRequest);

scheduleMaintenanceEnd();

httpServer.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
