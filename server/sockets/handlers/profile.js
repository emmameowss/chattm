import { themePresetIds, io, clerk } from "../../context.js";
import { setProfileBio, setProfileTheme, setProfileNameplate, setProfileAvatarRing, setProfileBannerFocus, clearProfileBanner, BADGE_DISPLAY_VALUES, setBadgeDisplay, setProfilePronouns, getRole, getEmailByHandleAt, getEmailByHandle, dmStore, getStoredUsername, getHandle, getProfileData, getColor, getAvatar, isVerified, isRedVerified, getUserSettings, setAvatar, deleteAvatar, saveUsername, getHandleRecord, ensureHandle } from "../../db/index.js";
import { actionError } from "../../lib/errors.js";
import { normalizeHandle } from "../../lib/handles.js";
import { validateTheme, validateProfileStyle, validateFocus, canViewProfile } from "../../lib/profile.js";
import { checkRateLimit } from "../../lib/rate-limit.js";
import { isValidUsername } from "../../lib/validation.js";
import { publicProfileBadges } from "../../services/badges.js";
import { forEachUserSocket, emitAllUserLists, isInvisible, emitUserList, emitOnlineUserCount } from "../../services/presence.js";
import { applyStatus, announceProfileChange, refreshDmProfiles, emitAuthorProfile, setCustomStatusFor, clearCustomStatusFor, deleteBannerObject, badgeSettingsFor, applyNameColor, shownBadges, customStatusFor, setHandleAs } from "../../services/profiles.js";

export function attachProfileHandlers(socket) {
  socket.on("setStatus", (status) => {
    try {
      applyStatus(socket.userEmail, status);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setBio", (bio) => {
    const b = String(bio ?? "").slice(0, 300);
    setProfileBio(socket.userEmail, b);
    announceProfileChange(socket.userEmail);
  });

  socket.on("setProfileAppearance", (payload) => {
    try {
      if (!checkRateLimit(socket.userEmail, "set-appearance", 30, 60_000)) throw actionError("you're changing your profile too fast, slow down", 429);
      const input = payload && typeof payload === "object" ? payload : {};
      const theme = input.theme === undefined ? undefined : validateTheme(input.theme, themePresetIds);
      const nameplate = input.nameplate === undefined ? undefined : validateProfileStyle(input.nameplate, themePresetIds, "nameplate");
      const avatarRing = input.avatarRing === undefined ? undefined : validateProfileStyle(input.avatarRing, themePresetIds, "avatar ring");
      const bannerFocus = input.bannerFocus && typeof input.bannerFocus === "object"
        ? validateFocus(input.bannerFocus.x, input.bannerFocus.y)
        : undefined;
      if (theme) setProfileTheme(socket.userEmail, theme);
      if (nameplate !== undefined) setProfileNameplate(socket.userEmail, nameplate);
      if (avatarRing !== undefined) {
        setProfileAvatarRing(socket.userEmail, avatarRing);
        refreshDmProfiles();
        emitAuthorProfile(socket.userEmail);
      }
      if (bannerFocus) setProfileBannerFocus(socket.userEmail, bannerFocus.x, bannerFocus.y);
      announceProfileChange(socket.userEmail);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setCustomStatus", (payload, acknowledge) => {
    const reply = typeof acknowledge === "function" ? acknowledge : null;
    try {
      setCustomStatusFor(socket.userEmail, payload);
      if (reply) reply({ success: true });
    } catch (error) {
      const message = error.expose ? error.message : "couldn't save your status";
      if (!error.expose) console.error("setCustomStatus failed:", error);
      if (reply) reply({ success: false, error: message });
      else socket.emit("commandError", message, "error");
    }
  });

  socket.on("clearCustomStatus", () => {
    if (!checkRateLimit(socket.userEmail, "custom-status", 20, 60_000)) {
      socket.emit("commandError", "you're changing your status too fast, slow down", "error");
      return;
    }
    clearCustomStatusFor(socket.userEmail);
  });

  socket.on("removeBanner", async () => {
    const removedKey = clearProfileBanner(socket.userEmail);
    await deleteBannerObject(removedKey);
    announceProfileChange(socket.userEmail);
  });

  socket.on("setBadgeDisplay", (input) => {
    try {
      if (!checkRateLimit(socket.userEmail, "set-badge", 20, 60_000)) throw actionError("you're changing badges too fast, slow down", 429);
      if (input !== null && !BADGE_DISPLAY_VALUES.includes(input)) throw actionError("pick one of the listed badges");
      if (input && input !== "none" && !badgeSettingsFor(socket.userEmail).unlocked[input]) throw actionError("you don't have that badge yet");
      setBadgeDisplay(socket.userEmail, input);
      forEachUserSocket(socket.userEmail, (s) => s.emit("badgeDisplayChanged", input));
      emitAllUserLists();
      emitAuthorProfile(socket.userEmail);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setColor", (input) => {
    try {
      applyNameColor(socket.userEmail, input);
    } catch (error) {
      socket.emit("commandError", error.message, "error");
    }
  });

  socket.on("setPronouns", (pronouns) => {
    const p = String(pronouns ?? "").slice(0, 40);
    setProfilePronouns(socket.userEmail, p);
    refreshDmProfiles();
    announceProfileChange(socket.userEmail);
  });

  socket.on("getProfile", (reqUsername, at) => {
    if (!reqUsername || typeof reqUsername !== "string") {
      socket.emit("profileData", null);
      return;
    }
    try {
      const staff = ["mod", "admin", "owner"].includes(getRole(socket.userEmail));
      const email = staff && Number.isFinite(at) ? getEmailByHandleAt(reqUsername, at) : getEmailByHandle(reqUsername);
      if (!email) {
        socket.emit("profileData", null);
        return;
      }
      if (!canViewProfile(socket.userEmail, email, dmStore.hasBlock)) {
        if (dmStore.hasBlock(socket.userEmail, email)) {
          socket.emit("profileData", { username: getStoredUsername(email) || reqUsername, handle: getHandle(email),
            blockedByMe: true });
        } else {
          socket.emit("profileData", { username: getStoredUsername(email) || reqUsername, handle: getHandle(email), unavailable: true });
        }
        return;
      }
      const profile = getProfileData(email);
      const role = getRole(email)
      const invisible = isInvisible(email);
      const isOwnProfile = socket.userEmail === email;
      const isOnline = (isOwnProfile || !invisible) && [...io.sockets.sockets.values()].some(
        (s) => s.userEmail === email && s.username,
      );
      socket.emit("profileData", {
        username: getStoredUsername(email) || reqUsername,
        handle: getHandle(email),
        bio: profile.bio ?? "",
        status: invisible && !isOwnProfile ? "offline" : profile.status ?? "",
        pronouns: profile.pronouns ?? "",
        color: getColor(email),
        avatar: getAvatar(email),
        avatarRing: profile.avatarRing,
        role,
        ...shownBadges(email, { owner: role === "owner", verified: isVerified(email), redVerified: isRedVerified(email) }),
        online: isOnline,
        lastSeen: isOnline || invisible || (!isOwnProfile && !getUserSettings(email).showLastSeen) ? null : (profile.lastSeen ?? null),
        banner: profile.bannerUrl ? { url: profile.bannerUrl, focusX: profile.bannerFocusX, focusY: profile.bannerFocusY } : null,
        theme: profile.themePreset || profile.themeTop ? { top: profile.themeTop, bottom: profile.themeBottom, preset: profile.themePreset } : null,
        customStatus: customStatusFor(email, { includeHidden: isOwnProfile }),
        profileBadges: publicProfileBadges(email),
      });
    } catch (e) {
      console.error("getProfile error:", e);
      socket.emit("profileData", null);
    }
  });

  // Profile pictures live in Clerk. The client uploads or removes the image
  // via clerk-js, then asks us to re-sync. We read the authoritative image URL
  // straight from Clerk (never trusting a client-supplied URL) so a user can't
  // spoof someone else's picture.
  socket.on("refreshAvatar", async () => {
    try {
      // sessions minted before we stored the Clerk id fall back to an email
      // lookup (then cache it so subsequent refreshes are cheap)
      if (!socket.clerkId) {
        const list = await clerk.users.getUserList({
          emailAddress: [socket.userEmail],
          limit: 1,
        });
        socket.clerkId = list.data?.[0]?.id ?? null;
      }
      if (!socket.clerkId) return;
      const u = await clerk.users.getUser(socket.clerkId);
      const url = u.hasImage ? u.imageUrl : null;
      if (url) setAvatar(socket.userEmail, url);
      else deleteAvatar(socket.userEmail);
      socket.cachedAvatar = url;
      socket.emit("savedAvatar", url);
      refreshDmProfiles();
      emitAuthorProfile(socket.userEmail);
      emitUserList(socket.currentChannel);
    } catch (e) {
      console.error("refreshAvatar failed:", e);
    }
  });

  socket.on("setUsername", (name) => {
    if (!isValidUsername(name)) {
      if (name === 'pending') {
        socket.emit('commandError', 'you cannot set your username to "pending"', 'error')
      } else {
        socket.emit(
          "commandError",
          "invalid display name, make sure it's within the character limit and uses only letters and numbers",
          'error',
        );
      }
      return;
    }
    const prevUser = socket.username;
    socket.username = name;
    if (prevUser !== name) emitOnlineUserCount();
    saveUsername(socket.userEmail, name);
    if (!socket.handle) {
      const record = getHandleRecord(socket.userEmail) ?? { handle: ensureHandle(socket.userEmail, name), confirmed: 0 };
      socket.handle = record.handle;
      socket.handleConfirmed = !!record.confirmed;
      socket.emit("savedHandle", { handle: socket.handle, confirmed: socket.handleConfirmed });
    }
    refreshDmProfiles();
    if (prevUser && prevUser !== name) {
      socket.broadcast.emit("userRenamedSys", { from: prevUser, to: name });
      socket.emit("userRenamed", { from: prevUser, to: name });
      emitAuthorProfile(socket.userEmail);
    }
    emitAllUserLists();
  });

  socket.on("setHandle", async (input) => {
    try {
      await setHandleAs(socket.userEmail, input);
    } catch (e) {
      socket.emit("commandError", e.expose ? e.message : "could not change your username", "error");
      if (e.statusCode === 409) socket.emit("handleTaken", normalizeHandle(input));
    }
  });
}
