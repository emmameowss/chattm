import { appendFile } from "fs/promises";
import { io } from "../context.js";
import { getEmailByHandle, addBan, addIpBan, removeIpBan, getBanIp, removeBan, setMute, getMute, deleteMute, getStoredUsername, getHandle, saveUsername, setColor, setHidden, removeHidden } from "../db/index.js";
import { canUseRedColor, RED_VERIFIED_COLOR, NAME_FLAG_COLORS, isBlockedColor } from "../lib/colors.js";
import { isEmailTarget, normalizeHandle } from "../lib/handles.js";
import { parseDuration, isValidUsername } from "../lib/validation.js";
import { recordStaffAction } from "../services/audit.js";
import { banIpFor } from "../services/moderation.js";
import { findSocketByHandle, forEachUserSocket, emitAllUserLists } from "../services/presence.js";
import { refreshDmProfiles, emitAuthorProfile, setHandleAs } from "../services/profiles.js";

export function staffCommandTarget(command, rest) {
  return String(rest || "").trim().split(/\s+/, 1)[0] || null;
}

export const commands = {
  "/ban": {
    minRole: "admin",
    run: async (socket, rest, data) => {
      const args = rest.split(" ");
      let target = args[0] || "";
      const banReason = args.slice(1).join(" ") || "no reason given";
      if (!target) {
        recordStaffAction(socket, "ban", { outcome: "failed", details: { reason: banReason } });
        socket.emit("commandError", "usage: /ban <username or email> [reason]", 'error');
        return;
      }
      if (!isEmailTarget(target)) {
        target = getEmailByHandle(target);
        if (!target) {
          recordStaffAction(socket, "ban", { target: args[0] || null, outcome: "failed", details: { reason: banReason, failure: "target user not found" } });
          socket.emit("commandError", `no user found with username ${args[0]}`, 'error');
          return;
        }
      }
      const targetEmail = target;
      const bannedIp = banIpFor(targetEmail);
      addBan(targetEmail, banReason, bannedIp);
      addIpBan(bannedIp);
      recordStaffAction(socket, "ban", { target: targetEmail, details: { reason: banReason } });
      await appendFile(
        "bans.log",
        `${new Date().toISOString()}: ${socket.userEmail} (${socket.username}) banned ${targetEmail} - reason: ${banReason}\n`,
      );
      for (const [, s] of io.sockets.sockets) {
        if (s.userEmail === targetEmail) {
          s.emit("banned", banReason);
          s.skipLeaveMessage = true;
          s.disconnect();
        }
      }
      socket.emit("commandError", `banned ${targetEmail}`, 'success');
    },
  },
  "/unban": {
    minRole: "admin",
    run: (socket, rest) => {
      removeIpBan(getBanIp(rest));
      removeBan(rest);
      recordStaffAction(socket, "unban", { target: rest || null });
      socket.emit("commandError", `unbanned ${rest}`, 'success');
    },
  },
  "/kick": {
    minRole: "mod",
    run: async (socket, rest, data) => {
      const [targetUsername, ...reasonParts] = rest.split(" ");
      const kickReason = reasonParts.join(" ") || "kicked by server";
      if (!targetUsername) {
        recordStaffAction(socket, "kick", { outcome: "failed" });
        socket.emit("commandError", "usage: /kick <username> [reason]", 'error');
        return;
      }
      const target = findSocketByHandle(targetUsername);
      if (!target) {
        recordStaffAction(socket, "kick", { target: targetUsername, outcome: "failed", details: { reason: kickReason, failure: "target user is not online" } });
        socket.emit(
          "commandError",
          `no user found with username ${targetUsername}`,
          'error',
        );
        return;
      }
      target.emit("kicked", kickReason);
      target.skipLeaveMessage = true;
      target.disconnect();
      recordStaffAction(socket, "kick", { target: target.userEmail, details: { reason: kickReason } });
      socket.emit("commandError", `kicked ${targetUsername}`, 'success');
      await appendFile(
        "kicks.log",
        `${new Date().toISOString()}: ${socket.userEmail} (${data.username}) kicked ${targetUsername} - reason: ${kickReason}\n`,
      );
    },
  },
  "/mute": {
    minRole: "mod",
    run: async (socket, rest) => {
      const args = rest.split(" ");
      const targetUsername = args[0];
      const durationStr = args[1];
      const muteReason = args.slice(2).join(" ") || "no reason given";
      const targetEmail =
        findSocketByHandle(targetUsername)?.userEmail ?? null;
      if (!targetEmail) {
        recordStaffAction(socket, "mute", { target: targetUsername || null, outcome: "failed", details: { reason: muteReason, failure: "target user is not online" } });
        socket.emit(
          "commandError",
          `no user found with username ${targetUsername}`,
          'error',
        );
        return;
      }
      const durationMs = durationStr ? parseDuration(durationStr) : null;
      if (durationStr && !durationMs) {
        recordStaffAction(socket, "mute", { target: targetEmail, outcome: "failed", details: { reason: muteReason, duration: durationStr, failure: "invalid duration format" } });
        socket.emit("commandError", "invalid duration format", 'error');
        return;
      }
      setMute(
        targetEmail,
        muteReason,
        durationMs ? Date.now() + durationMs : null,
      );
      recordStaffAction(socket, "mute", { target: targetEmail, details: { reason: muteReason, duration: durationStr || "indefinite" } });
      const m = getMute(targetEmail);
      await appendFile(
        "mutes.log",
        `${new Date().toISOString()}: ${socket.userEmail}`,
      );
      forEachUserSocket(targetEmail, (s) =>
        s.emit("muted", { reason: muteReason, until: m.until }),
      );
      socket.emit(
        "commandError",
        `muted ${targetUsername}${durationStr ? " for " + durationStr : ""}`,
        'success',
      );
    },
  },
  "/unmute": {
    minRole: "mod",
    run: (socket, rest) => {
      const targetUsername = rest;
      const targetEmail =
        findSocketByHandle(targetUsername)?.userEmail ?? null;
      if (!targetEmail || !getMute(targetEmail)) {
        recordStaffAction(socket, "unmute", { target: targetUsername || null, outcome: "failed", details: { failure: "target user is not muted or online" } });
        socket.emit("commandError", `${targetUsername} is not muted`, 'info');
        return;
      }
      deleteMute(targetEmail);
      recordStaffAction(socket, "unmute", { target: targetEmail });
      forEachUserSocket(targetEmail, (s) => s.emit("unmuted"));
      socket.emit("commandError", `unmuted ${targetUsername}`, 'success');
    },
  },
  "/whois": {
    minRole: "owner",
    run: (socket, rest) => {
      const foundEmail = getEmailByHandle(rest);
      if (foundEmail) {
        socket.emit("commandError", `${getStoredUsername(foundEmail) ?? "no display name"} (@${getHandle(foundEmail)}): ${foundEmail}`, 'success');
      } else {
        socket.emit("commandError", `no user found with username "${rest}"`, 'error');
      }
    },
  },
  "/nick": {
    minRole: "user",
    run: (socket, rest) => {
      const nick = rest;
      if (!isValidUsername(nick)) {
        socket.emit("commandError", "invalid display name", 'error');
        return;
      }
      const prevUser = socket.username;
      socket.username = nick;
      saveUsername(socket.userEmail, nick);
      refreshDmProfiles();
      emitAuthorProfile(socket.userEmail);
      if (prevUser && prevUser !== nick) {
        socket.emit("userRenamed", { from: prevUser, to: nick });
      }
      emitAllUserLists();
    },
  },
  "/username": {
    minRole: "user",
    run: async (socket, rest) => {
      try {
        const handle = await setHandleAs(socket.userEmail, rest);
        socket.emit("commandError", `your username is now @${handle}`, 'success');
      } catch (e) {
        socket.emit("commandError", e.expose ? e.message : "could not change your username", 'error');
        if (e.statusCode === 409) socket.emit("handleTaken", normalizeHandle(rest));
      }
    },
  },
  "/color": {
    minRole: "user",
    run: (socket, rest) => {
      const colorinput = rest.toLowerCase();
      const prideFlags = {
        pride: "flag:pride",
        rainbow: "flag:pride",
        gay: "flag:gay",
        trans: "flag:trans",
        transgender: "flag:trans",
        bi: "flag:bi",
        bisexual: "flag:bi",
        lesbian: "flag:lesbian",
        nb: "flag:nb",
        nonbinary: "flag:nb",
        enby: "flag:nb",
      };
      if (["red-verified", "redverified"].includes(colorinput)) {
        if (!canUseRedColor(socket.userEmail)) {
          socket.emit("commandError", "only red verified users, admins and owners can use the red verified color", 'error');
          return;
        }
        setColor(socket.userEmail, RED_VERIFIED_COLOR);
        socket.cachedColor = RED_VERIFIED_COLOR;
        socket.emit("colorChanged", RED_VERIFIED_COLOR);
        emitAllUserLists();
        emitAuthorProfile(socket.userEmail);
        return;
      }
      const color = prideFlags[colorinput] ??
        [`flag:${colorinput}`, `gradient:${colorinput}`].find(key => NAME_FLAG_COLORS.has(key)) ??
        colorinput;
      if (isBlockedColor(color)) {
        socket.emit("commandError", "please choose a different color", 'error');
        return;
      }
      setColor(socket.userEmail, color);
      socket.cachedColor = color;
      socket.emit("colorChanged", color);
      emitAllUserLists();
      emitAuthorProfile(socket.userEmail);
    },
  },
  "/hide": {
    minRole: 'admin',
    run: (socket, rest) => {
      const targetEmail = getEmailByHandle(rest)
      if (!targetEmail) {
        recordStaffAction(socket, "hide", { target: rest || null, outcome: "failed", details: { failure: "target user not found" } });
        socket.emit('commandError', `no user found with username ${rest}`, 'error')
        return
      }
      setHidden(targetEmail)
      recordStaffAction(socket, "hide", { target: targetEmail });
      emitAllUserLists()
      socket.emit('commandError', `hid ${rest} from user list`, 'success')
    },
  },
  "/unhide": {
    minRole: 'admin',
    run: (socket, rest) => {
      const targetEmail = getEmailByHandle(rest)
      if (!targetEmail) {
        recordStaffAction(socket, "unhide", { target: rest || null, outcome: "failed", details: { failure: "target user not found" } });
        socket.emit('commandError', `no user found with username ${rest}`, 'error')
        return
      }
      removeHidden(targetEmail)
      recordStaffAction(socket, "unhide", { target: targetEmail });
      emitAllUserLists()
      socket.emit('commandError', `unhid ${rest} on user list`, 'success')
    },
  },
};

commands["/colour"] = commands["/color"];
