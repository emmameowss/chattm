import { renderProfile, themeBackground, statusExpiry } from "./profile.js";
import { keywordPattern, parseFormatting, plainText } from "./formatting.js";
import { phone, initMobileShell, openDrawer, closeDrawers, setDrawerUnread, pushOverlay, popOverlay, onLongPress, trackSheet } from "./mobile.js";
localStorage.removeItem("session");
let unread = 0;
let activity = false;
let username = localStorage.getItem("username") || 'pending'
let audioctx = null;
let isOwner = false;

// nuke the old userids forever
function checkForUserId() {
  if (localStorage.getItem('userId') && localStorage.getItem('uIdGone') !== true) {
    localStorage.removeItem('userId')
    localStorage.setItem('uIdGone', true)
  }
}

checkForUserId()

// colors
function nameHash(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++)
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return hash;
}

function showStatus(msg, color = "gray") {
  const e = document.querySelector("#upload-status");
  e.textContent = msg;
  e.style.display = "block";
  e.style.color = color || "gray";
}

function hideStatus() {
  const e = document.querySelector("#upload-status");
  e.style.display = "none";
  e.textContent = "";
}

function getNameColor(name, handle) {
  if (!name) return "var(--muted)";
  if (handle === "emma") return "hotpink";
  return `hsl(${nameHash(name) % 360}, 70%, var(--name-lightness))`;
}

function isSystemMessage(data) {
  return data.username === "SYSTEM" && data.system;
}

// more button
const moreBtn = document.querySelector("#more-btn");
const moreMenu = document.querySelector("#more-menu");

moreBtn.addEventListener("click", () => {
  moreMenu.classList.toggle("open");
});

document.addEventListener("click", (e) => {
  const modalOverlay = document.querySelector("#modal-overlay");
  if (modalOverlay.contains(e.target)) return;
  if (!moreMenu.contains(e.target) && !moreBtn.contains(e.target)) {
    moreMenu.classList.remove("open");
  }
});

const desktopCard = document.querySelector("#desktop-card");
if (navigator.userAgent.includes("chattm-desktop/")) {
  desktopCard.remove();
  document.querySelector("#more-desktop").remove();
} else {
  const desktopPointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  desktopCard.hidden = !desktopPointer || localStorage.getItem("desktopCardDismissed") === "1";
  document.querySelector("#desktop-card-close").addEventListener("click", () => {
    localStorage.setItem("desktopCardDismissed", "1");
    desktopCard.hidden = true;
  });
}

// settings panel
const settingsBtn = document.querySelector("#settings-btn");
const settingsPanel = document.querySelector("#settings-panel");
const settingsBackdrop = document.querySelector("#settings-backdrop");
const settingsClose = document.querySelector("#settings-close");

const settingsInner = document.querySelector("#settings-inner");
const settingsNavItems = [...document.querySelectorAll(".settings-nav-item")];
const settingsSections = [...document.querySelectorAll(".settings-section")];
const settingsCompact = window.matchMedia("(max-width: 640px)");
let settingsSection = "profile";
let settingsReturnFocus = null;

function showSettingsSection(name, focusContent = false) {
  settingsSection = name;
  for (const item of settingsNavItems) {
    const active = item.dataset.section === name;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  for (const section of settingsSections) section.hidden = section.dataset.section !== name;
  document.querySelector("#settings-section-title").textContent =
    settingsNavItems.find((item) => item.dataset.section === name)?.querySelector("span").textContent || name;
  settingsInner.dataset.view = "section";
  document.querySelector("#settings-sections").scrollTop = 0;
  settingsPanel.dispatchEvent(new CustomEvent("settingssection", { detail: name }));
  if (focusContent) (settingsCompact.matches ? document.querySelector("#settings-back") : document.querySelector("#settings-section-title")).focus();
}

const profileTabs = [...document.querySelectorAll("#settings-profile-tabs [role='tab']")];

function showProfileTab(name) {
  for (const tab of profileTabs) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
  }
}

for (const tab of profileTabs) {
  tab.addEventListener("click", () => showProfileTab(tab.dataset.tab));
  tab.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = profileTabs[(profileTabs.indexOf(tab) + step + profileTabs.length) % profileTabs.length];
    showProfileTab(next.dataset.tab);
    next.focus();
  });
}
showProfileTab("about");

function openSettings(section, { focusField } = {}) {
  closeDrawers();
  settingsReturnFocus = document.activeElement;
  settingsPanel.style.display = "block";
  settingsBackdrop.style.display = "block";
  moreMenu.classList.remove("open");
  showSettingsSection(section || "profile");
  if (!section && settingsCompact.matches) settingsInner.dataset.view = "list";
  const field = focusField ? document.getElementById(focusField) : null;
  if (field && !field.disabled && !field.closest("[hidden]")) {
    field.scrollIntoView({ block: "center" });
    field.focus({ preventScroll: true });
  } else if (settingsCompact.matches && settingsInner.dataset.view === "section") document.querySelector("#settings-back").focus();
  else settingsNavItems.find((item) => item.dataset.section === settingsSection)?.focus();
}

function closeSettings() {
  settingsPanel.style.display = "none";
  settingsBackdrop.style.display = "none";
  settingsPanel.dispatchEvent(new CustomEvent("settingsclose"));
  if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus();
  settingsReturnFocus = null;
}

for (const item of settingsNavItems) {
  item.addEventListener("click", (e) => showSettingsSection(item.dataset.section, settingsCompact.matches && e.detail === 0));
}

const settingsNav = document.querySelector("#settings-nav");
const settingsSearchInput = document.querySelector("#settings-search-input");
const settingsSearchResults = document.querySelector("#settings-search-results");
const settingLabelSelector = ".settings-subheading, .settings-row-label, .settings-field-label";
const settingsEntries = settingsNavItems.flatMap((item) => {
  const name = item.dataset.section;
  const section = settingsSections.find((el) => el.dataset.section === name);
  const title = item.querySelector("span").textContent;
  let current = { name, section, title, label: title, text: title, target: null };
  const entries = [current];
  for (const el of section.querySelectorAll(`${settingLabelSelector}, .settings-hint, [role="radio"], button, dd`)) {
    const text = el.textContent.replace(/\s+/g, " ").trim().toLowerCase();
    if (!text) continue;
    if (el.matches(settingLabelSelector)) {
      current = { name, section, title, label: text, text: `${text} ${el.dataset.search || ""}`, target: el };
      entries.push(current);
    } else current.text += ` ${text}`;
  }
  return entries;
});

function findSettings(query) {
  const words = query.split(/\s+/);
  const rank = ({ label }) => (label.startsWith(query) ? 0 : label.includes(query) ? 1 : 2);
  const matches = settingsEntries.filter(({ text, target, section }) => {
    const hidden = target?.closest("[hidden]:not(.settings-tab-panel)");
    return (!hidden || hidden === section) && words.every((word) => text.includes(word));
  });
  const named = matches.filter(({ label }) => words.every((word) => label.includes(word)));
  return (named.length ? named : matches)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 12);
}

function openSettingsResult({ name, target }) {
  showSettingsSection(name, true);
  if (!target) return;
  const tab = profileTabs.find((el) => document.getElementById(el.getAttribute("aria-controls")).contains(target));
  if (tab) showProfileTab(tab.dataset.tab);
  const fold = target.closest("details");
  if (fold) fold.open = true;
  const row = target.closest(".settings-switch-row, .settings-range-row");
  const found = row || target;
  found.scrollIntoView({ block: "center" });
  row?.querySelector("input")?.focus({ preventScroll: true });
  found.classList.add("settings-found");
  setTimeout(() => found.classList.remove("settings-found"), 1600);
}

function renderSettingsSearch() {
  const query = settingsSearchInput.value.trim().toLowerCase();
  settingsNav.classList.toggle("searching", !!query);
  settingsSearchResults.hidden = !query;
  const results = query ? findSettings(query) : [];
  settingsSearchResults.replaceChildren(...results.map((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "settings-search-result";
    const label = document.createElement("span");
    label.textContent = entry.label;
    button.appendChild(label);
    if (entry.target) {
      const place = document.createElement("small");
      place.textContent = entry.title;
      button.appendChild(place);
    }
    button.addEventListener("click", () => openSettingsResult(entry));
    return button;
  }));
  if (query && !results.length) settingsSearchResults.textContent = "no settings found";
}

function clearSettingsSearch() {
  settingsSearchInput.value = "";
  renderSettingsSearch();
}

settingsSearchInput.addEventListener("input", renderSettingsSearch);
settingsSearchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    settingsSearchResults.querySelector("button")?.click();
  } else if (e.key === "Escape" && settingsSearchInput.value) {
    e.preventDefault();
    e.stopPropagation();
    clearSettingsSearch();
  }
});
settingsPanel.addEventListener("settingsclose", clearSettingsSearch);

document.querySelector("#settings-back").addEventListener("click", () => {
  settingsInner.dataset.view = "list";
  settingsNavItems.find((item) => item.dataset.section === settingsSection)?.focus();
});

settingsCompact.addEventListener("change", () => {
  if (!settingsCompact.matches) settingsInner.dataset.view = "section";
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || settingsPanel.style.display === "none") return;
  const picker = document.querySelector("#reaction-picker");
  if (picker && !picker.hidden) return;
  if (document.querySelector("#modal-overlay")?.style.display === "flex" || document.querySelector("#block-dialog")?.open) return;
  e.preventDefault();
  if (settingsCompact.matches && settingsInner.dataset.view === "section") document.querySelector("#settings-back").click();
  else closeSettings();
});

settingsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  openSettings();
});

function reactionPickerOpen() {
  const picker = document.querySelector("#reaction-picker");
  return !!picker && !picker.hidden;
}

settingsClose.addEventListener("click", closeSettings);
settingsBackdrop.addEventListener("click", () => {
  if (!reactionPickerOpen()) closeSettings();
});

document.addEventListener("click", (e) => {
  if (
    settingsPanel.style.display !== "none" &&
    !settingsPanel.contains(e.target) &&
    !e.target.closest?.("#reaction-picker") &&
    !reactionPickerOpen() &&
    e.target.id !== "avatar-input" &&
    !e.target.closest?.("#modal-overlay, #block-dialog, #status-dialog") &&
    e.target !== settingsBtn
  ) {
    closeSettings();
  }
});

function devInstanceBadge() {

  const devHosts = ["staging.chattm.app", "localhost", "127.0.0.1"]

  if (!devHosts.includes(window.location.hostname)) return
  
  const h1 = document.querySelector("h1")
  if (!h1) {
    // If h1 doesn't exist yet, wait for DOM to load
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', devInstanceBadge)
    }
    return
  }
  
  if (h1.querySelector(".dev-badge")) return // Already added

  const badge = document.createElement('span')
  badge.className = 'dev-badge'

  if (window.location.hostname === "staging.chattm.app") {
    badge.textContent = "staging"
    badge.title = "this is a staging instance of chat™, updates are done on every push to dev"
  } else {
    badge.textContent = 'dev'
    badge.title = 'this is a dev instance of chat™'
  }
  h1.appendChild(badge)
}


function loadVersionStatus(forceRefresh = false) {
  fetch(`/version${forceRefresh ? "?refresh=1" : ""}`)
    .then((r) => r.json())
    .then((v) => {
      if (v.upToDate === null) return;
      const el = document.querySelector("#version-status");
      el.classList.remove("outdated");
      if (v.upToDate) {
        el.textContent = `up to date (${v.currentCommit})`;
      } else if (v.ahead) {
        el.textContent = `${v.ahead} commit${v.ahead === 1 ? "" : "s"} ahead (${v.currentCommit})`;
      } else {
        el.textContent = `${v.behind} commit${v.behind === 1 ? "" : "s"} behind (${v.currentCommit})`;
        el.classList.add("outdated");
      }
    })
    .catch(() => {});
}
loadVersionStatus();
devInstanceBadge();

// lightbox
function lightbox(src) {
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:1000;display:flex;align-items:center;justify-content:center;cursor:zoom-out";
  const img = document.createElement("img");
  img.src = src;
  img.style.cssText =
    "max-width:90vw;max-height:90vh;border-radius:6px;object-fit:contain";
  overlay.appendChild(img);
  overlay.addEventListener("click", () => overlay.remove());
  document.body.appendChild(overlay);
}


let customEmoji = {};

const RED_VERIFIED_COLOR = "red-verified";

const flags = {
  ...Object.fromEntries((window.NAME_COLORS || []).map((color) => [color.value, color.gradient])),
  [RED_VERIFIED_COLOR]: "linear-gradient(135deg, #3d0a0f, #5a151c)",
};

const BADGE_IMAGES = {
  owner: "https://cdn.chattm.app/verified_owner.png",
  red: "https://cdn.chattm.app/verified_red.png",
  verified: "https://cdn.chattm.app/verified.png",
};

function nameColorFor(color, name, handle) {
  return color || getNameColor(name, handle);
}

function applyFlagColor(el, color) {
  const gradient = flags[color];
  if (gradient) {
    el.style.color = "transparent";
    el.style.backgroundImage = gradient;
    el.style.backgroundClip = "text";
    el.style.webkitBackgroundClip = "text";
  } else {
    el.style.color = color;
    el.style.backgroundImage = "";
    el.style.backgroundClip = "";
    el.style.webkitBackgroundClip = "";
  }
}

// hca stuff part 9 (live server really hates me)
// The server renders this app only for a valid HttpOnly session cookie.
if (new URLSearchParams(window.location.hash.slice(1)).has("session")) {
  window.history.replaceState({}, "", window.location.pathname + window.location.search);
}

const DISPLAY_NAME_SETUP = {
  title: "choose a display name",
  text: "pick a name to show in chat",
  placeholder: "display name",
  button: "enter chat",
  value: "",
  maxLength: 20,
  validate: (name) => !name ? "please enter a display name"
    : /^[a-zA-Z0-9- ]{1,20}$/.test(name) && !name.includes("  ") ? "" : "only letters, numbers, spaces and hyphens (max 20 chars)",
}

function handleSetup(value) {
  return {
    title: "pick your username",
    text: "your username is unique. it's used for @mentions, DMs and signing in",
    placeholder: "username",
    button: "save username",
    value,
    maxLength: 21,
    validate: (name) => /^@?[a-zA-Z0-9_-]{4,20}$/.test(name) ? "" : "4-20 characters: letters, numbers, _ or -",
  }
}

function showUsernameSetupPanel(initialError = "", options = DISPLAY_NAME_SETUP) {
  return new Promise((resolve) => {
    const backdrop = document.querySelector("#username-setup-backdrop");
    const panel = document.querySelector("#username-setup-panel");
    const input = document.querySelector("#username-setup-input");
    const error = document.querySelector("#username-setup-error");
    const submit = document.querySelector("#username-setup-submit");
    document.querySelector("#username-setup-title").textContent = options.title;
    document.querySelector("#username-setup-text").textContent = options.text;
    input.placeholder = options.placeholder;
    input.maxLength = options.maxLength;
    input.value = options.value;
    submit.textContent = options.button;
    backdrop.style.display = "block";
    panel.style.display = "flex";
    error.textContent = initialError;
    error.style.display = initialError ? "block" : "none";
    input.focus();
    function onKey(e) {
      if (e.key === "Enter") trySubmit();
    }
    function trySubmit() {
      const name = input.value.trim();
      const problem = options.validate(name);
      if (problem) {
        error.textContent = problem;
        error.style.display = "block";
        input.focus();
        return;
      }
      backdrop.style.display = "none";
      panel.style.display = "none";
      submit.removeEventListener("click", trySubmit);
      input.removeEventListener("keydown", onKey);
      resolve(name);
    }
    submit.addEventListener("click", trySubmit);
    input.addEventListener("keydown", onKey);
  });
}

  let hasServerUsername = false;
  let handle = null;
  let handleConfirmed = true;
  let handlePromptOpen = false;
  let chosenUsername = null;
  try {
    const meResponse = await fetch(`/me`, {
      credentials: 'same-origin'
    });
    if (!meResponse.ok) {
      window.location.href = "/signout";
      throw new Error("session expired");
    }
    const me = await meResponse.json();
    if (!me.username)
      chosenUsername = await showUsernameSetupPanel();
  } catch {}
  if (chosenUsername) username = chosenUsername;

  const socket = io(
    window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1"
      ? "http://localhost:3000"
      : window.location.origin, // set this to the ip/url of the site/proxy you're using for the backend server thing
    {
      withCredentials: true,
      transports: ["websocket"],
    },
  );
  window.bindVerificationNotifications(socket);
  const maxmessages = 100;
  const MAX_SIZE = 50 * 1024 * 1024; // 50mb limit

  // profile button (replaces old username form)
  let myBio = "";
  let myStatus = "";
  let myPronouns = "";
  let myCustomStatus = null;
  let myAvatar = null;
  let myBanner = null;
  let myTheme = null;
  let myNameplate = null;
  let myAvatarRing = null;
  let myVerified = false;
  let myRedVerified = false;
  let myColor = null;
  let myBadgeDisplay = null;
  let role = "user";

  function updateProfileBtn() {
    const btn = document.querySelector("#profile-btn");
    btn.innerHTML = "";
    if (myAvatar) {
      const img = document.createElement("img");
      img.src = myAvatar;
      btn.appendChild(img);
    } else {
      const pl = document.createElement("span");
      pl.className = "btn-avatar-placeholder";
      pl.textContent = (username || "?")[0];
      pl.style.backgroundColor = `hsl(${nameHash(username) % 360}, 55%, 38%)`;
      btn.appendChild(pl);
    }
    window.applyAvatarRing(btn.firstChild, myAvatarRing);
    const nameSpan = document.createElement("span");
    nameSpan.textContent = username;
    applyFlagColor(nameSpan, nameColorFor(myColor, username, handle));
    const nameRow = document.createElement("span");
    nameRow.className = "profile-btn-name";
    nameRow.appendChild(nameSpan);
    const shownBadge = myShownBadge();
    if (BADGE_IMAGES[shownBadge]) {
      const badge = document.createElement("img");
      badge.className = "profile-btn-badge";
      badge.src = BADGE_IMAGES[shownBadge];
      badge.alt = "";
      nameRow.appendChild(badge);
    }
    btn.appendChild(nameRow);
  }

  function applyNameplate(el, value) {
    el.querySelector(":scope > .nameplate")?.remove();
    const plate = window.makeNameplate(value);
    el.classList.toggle("has-nameplate", !!plate);
    if (plate) el.prepend(plate);
  }

  updateProfileBtn();
  document.querySelector("#profile-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    closeQuickStatus();
    closeDrawers();
    openProfileCard(handle || username, e.currentTarget);
  });

  const syncedPreferences = [
    "theme", "accent", "textSize", "density", "clock24", "reduceMotion", "highContrast", "dataSaver", "showReactions",
    "tooltipsHidden", "showCharCounter", "soundMentions", "soundDms", "tabUnread", "notificationSound",
    "notificationVolume", "quietHours", "mutedChannels", "quickReactions",
  ];
  const preferenceRefreshers = [];
  let preferencesReady = false;
  let preferenceTimer = null;

  if (localStorage.getItem("lightMode") !== null) {
    if (localStorage.getItem("theme") === null && localStorage.getItem("lightMode") === "true") localStorage.setItem("theme", "light");
    localStorage.removeItem("lightMode");
  }

  function unsyncedPreferences() {
    const keys = loadJson("unsyncedPreferences", []);
    return new Set(Array.isArray(keys) ? keys.filter((key) => syncedPreferences.includes(key)) : []);
  }

  function storeUnsyncedPreferences(keys) {
    if (keys.size) localStorage.setItem("unsyncedPreferences", JSON.stringify([...keys]));
    else localStorage.removeItem("unsyncedPreferences");
  }

  function storePreference(key, value) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }

  function savePreference(key, value) {
    storePreference(key, value);
    if (!syncedPreferences.includes(key)) return;
    storeUnsyncedPreferences(unsyncedPreferences().add(key));
    queuePreferenceSync(800);
  }

  function queuePreferenceSync(delay) {
    clearTimeout(preferenceTimer);
    preferenceTimer = setTimeout(syncPreferences, delay);
  }

  async function syncPreferences() {
    const keys = unsyncedPreferences();
    if (!preferencesReady || !keys.size) return;
    const preferences = Object.fromEntries([...keys].map((key) => [key, localStorage.getItem(key)]));
    try {
      await accountRequest("setPreferences", { preferences });
    } catch {
      queuePreferenceSync(15000);
      return;
    }
    const left = [...unsyncedPreferences()].filter((key) => !Object.hasOwn(preferences, key) || localStorage.getItem(key) !== preferences[key]);
    storeUnsyncedPreferences(new Set(left));
    if (left.length) queuePreferenceSync(800);
  }

  function refreshPreferences() {
    for (const refresh of preferenceRefreshers) refresh();
  }

  function receivePreferences(saved) {
    const unsynced = unsyncedPreferences();
    for (const key of syncedPreferences) {
      if (!saved) {
        if (localStorage.getItem(key) !== null) unsynced.add(key);
      } else if (!unsynced.has(key)) storePreference(key, saved[key] ?? null);
    }
    storeUnsyncedPreferences(unsynced);
    preferencesReady = true;
    refreshPreferences();
    syncPreferences();
  }

  function storedFlag(key, fallback) {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "true";
  }

  if (localStorage.getItem("notifymuted") !== null) {
    const legacyMuted = localStorage.getItem("notifymuted") === "true";
    if (localStorage.getItem("soundMentions") === null) localStorage.setItem("soundMentions", !legacyMuted);
    if (localStorage.getItem("soundDms") === null) localStorage.setItem("soundDms", !legacyMuted);
    localStorage.removeItem("notifymuted");
  }
  const readNotificationPrefs = () => ({
    soundMentions: storedFlag("soundMentions", true),
    soundDms: storedFlag("soundDms", true),
    tabUnread: storedFlag("tabUnread", true),
    browserNotifications: storedFlag("browserNotifications", false),
  });
  const notificationPrefs = readNotificationPrefs();
  preferenceRefreshers.push(() => {
    Object.assign(notificationPrefs, readNotificationPrefs());
    updateTabTitle();
  });

  function bindSwitch(id, key, onChange) {
    const input = document.querySelector(`#${id}`);
    input.checked = notificationPrefs[key];
    input.addEventListener("change", () => {
      notificationPrefs[key] = input.checked;
      savePreference(key, input.checked);
      onChange?.(input);
    });
    preferenceRefreshers.push(() => { input.checked = notificationPrefs[key]; });
    return input;
  }

  bindSwitch("setting-sound-mentions", "soundMentions");
  bindSwitch("setting-sound-dms", "soundDms");
  bindSwitch("setting-tab-unread", "tabUnread", () => updateTabTitle());

  const notificationHint = document.querySelector("#settings-notification-hint");
  const browserNotificationSwitch = bindSwitch("setting-browser-notifications", "browserNotifications", async (input) => {
    if (!input.checked) return updateNotificationHint();
    if (!("Notification" in window)) {
      input.checked = false;
      notificationPrefs.browserNotifications = false;
      localStorage.setItem("browserNotifications", false);
      return updateNotificationHint();
    }
    if (Notification.permission !== "granted") {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        input.checked = false;
        notificationPrefs.browserNotifications = false;
        localStorage.setItem("browserNotifications", false);
      }
    }
    updateNotificationHint();
  });

  function updateNotificationHint() {
    if (!("Notification" in window)) {
      notificationHint.textContent = "this browser doesn't support notifications.";
      browserNotificationSwitch.disabled = true;
    } else if (Notification.permission === "denied") {
      notificationHint.textContent = "notifications are blocked for chat™ in your browser settings.";
    } else {
      notificationHint.textContent = "for mentions, keywords and direct messages while chat™ is in the background.";
    }
  }
  updateNotificationHint();

  const readSoundPrefs = () => ({
    sound: ["beep", "chime", "pop"].includes(localStorage.getItem("notificationSound")) ? localStorage.getItem("notificationSound") : "beep",
    volume: Math.min(100, Math.max(0, Number(localStorage.getItem("notificationVolume") ?? 100) || 0)),
  });
  const soundPrefs = readSoundPrefs();

  function loadJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value ?? fallback;
    } catch {
      return fallback;
    }
  }

  const readQuietHours = () => ({ enabled: false, start: "22:00", end: "08:00", ...loadJson("quietHours", {}) });
  const readMutedChannels = () => {
    const saved = loadJson("mutedChannels", []);
    return new Set(Array.isArray(saved) ? saved : []);
  };
  const quietHours = readQuietHours();
  let mutedChannels = readMutedChannels();
  const saveMutedChannels = () => savePreference("mutedChannels", JSON.stringify([...mutedChannels]));
  preferenceRefreshers.push(() => {
    Object.assign(soundPrefs, readSoundPrefs());
    Object.assign(quietHours, readQuietHours());
    mutedChannels = readMutedChannels();
  });

  const paneLimits = { sidebar: { min: 140, max: 320, fallback: 230 }, userlist: { min: 140, max: 320, fallback: 180 } };
  const minChatWidth = 360;

  function paneWidth(name) {
    const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${name}-width`));
    return Number.isFinite(value) ? value : paneLimits[name].fallback;
  }

  function setPaneWidth(name, width) {
    const other = name === "sidebar" ? "userlist" : "sidebar";
    const room = window.innerWidth - paneWidth(other) - minChatWidth;
    const { min, max } = paneLimits[name];
    const value = Math.round(Math.max(min, Math.min(max, room, width)));
    document.documentElement.style.setProperty(`--${name}-width`, `${value}px`);
  }

  function savePaneWidth(name) {
    localStorage.setItem(`${name}Width`, String(paneWidth(name)));
  }

  function resetPaneWidth(name) {
    document.documentElement.style.removeProperty(`--${name}-width`);
    localStorage.removeItem(`${name}Width`);
  }

  for (const name of Object.keys(paneLimits)) {
    const stored = Number(localStorage.getItem(`${name}Width`));
    if (stored) setPaneWidth(name, stored);
  }

  window.addEventListener("resize", () => {
    for (const name of Object.keys(paneLimits)) {
      if (localStorage.getItem(`${name}Width`)) setPaneWidth(name, Number(localStorage.getItem(`${name}Width`)));
    }
  });

  for (const [name, selector] of [["sidebar", "#sidebar-resize"], ["userlist", "#userlist-resize"]]) {
    const handle = document.querySelector(selector);
    if (!handle) continue;
    const widthAt = (x) => (name === "sidebar" ? x : window.innerWidth - x);
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("dragging");
      document.documentElement.classList.add("pane-resizing");
    });
    handle.addEventListener("pointermove", (e) => {
      if (handle.hasPointerCapture(e.pointerId)) setPaneWidth(name, widthAt(e.clientX));
    });
    handle.addEventListener("lostpointercapture", () => {
      handle.classList.remove("dragging");
      document.documentElement.classList.remove("pane-resizing");
      savePaneWidth(name);
    });
    handle.addEventListener("dblclick", () => resetPaneWidth(name));
    handle.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const step = (e.key === "ArrowRight") === (name === "sidebar") ? 10 : -10;
      setPaneWidth(name, paneWidth(name) + step);
      savePaneWidth(name);
    });
  }

  function inQuietHours() {
    if (!quietHours.enabled) return false;
    const toMinutes = (value) => {
      const [h, m] = String(value).split(":").map(Number);
      return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
    };
    const start = toMinutes(quietHours.start);
    const end = toMinutes(quietHours.end);
    if (start === null || end === null || start === end) return false;
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  }

  function alertsAllowed() {
    return myStatus !== "dnd" && !inQuietHours();
  }

  function notifyBackground(title, body, onClick) {
    if (!notificationPrefs.browserNotifications || !alertsAllowed() || !document.hidden) return;
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const notification = new Notification(title, { body: plainText(body), ...(window.DESKTOP_VERSION ? {} : { icon: "/favicon.ico" }) });
    notification.onclick = () => {
      window.focus();
      onClick?.();
      notification.close();
    };
  }

  function updateTabTitle() {
    const count = notificationPrefs.tabUnread
      ? unread + dmConversations.reduce((total, c) => total + c.unread, 0) +
        privateChannels.reduce((total, c) => total + c.unread, 0)
      : 0;
    document.title = count ? `(${count}) chat™` : "chat™";
    document.documentElement.dataset.desktopUnread = count;
    window.chattmDesktop?.setBadge(count);
  }

  const themeQuery = window.matchMedia("(prefers-color-scheme: light)");
  let theme = localStorage.getItem("theme") || "dark";
  const themeButtons = [...document.querySelectorAll("#settings-theme [data-theme]")];

  function applyTheme() {
    const light = theme === "light" || (theme === "system" && themeQuery.matches);
    document.documentElement.classList.toggle("light", light);
    for (const button of themeButtons) {
      const selected = button.dataset.theme === theme;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-checked", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
  }

  applyTheme();
  preferenceRefreshers.push(() => {
    theme = localStorage.getItem("theme") || "dark";
    applyTheme();
  });
  themeQuery.addEventListener("change", () => {
    if (theme === "system") applyTheme();
  });
  for (const button of themeButtons) {
    button.addEventListener("click", () => {
      theme = button.dataset.theme;
      savePreference("theme", theme);
      applyTheme();
    });
    button.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      const step = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : -1;
      const next = themeButtons[(themeButtons.indexOf(button) + step + themeButtons.length) % themeButtons.length];
      next.click();
      next.focus();
    });
  }

  const accentOptions = [
    ["pink", "#f5a9b8"], ["purple", "#c4a7f5"], ["blue", "#8ab4f8"], ["teal", "#7fd6c8"],
    ["green", "#9ad48a"], ["orange", "#f5b97f"], ["red", "#f28b82"],
  ];
  const readDisplayPrefs = () => ({
    accent: accentOptions.some(([name]) => name === localStorage.getItem("accent")) ? localStorage.getItem("accent") : "pink",
    textSize: ["small", "default", "large"].includes(localStorage.getItem("textSize")) ? localStorage.getItem("textSize") : "default",
    density: ["grouped", "separate", "compact"].includes(localStorage.getItem("density")) ? localStorage.getItem("density") : "grouped",
    clock24: localStorage.getItem("clock24") === "true",
    reduceMotion: localStorage.getItem("reduceMotion") === "true",
    highContrast: localStorage.getItem("highContrast") === "true",
    dataSaver: localStorage.getItem("dataSaver") === "true",
    showReactions: localStorage.getItem("showReactions") !== "false",
  });
  const displayPrefs = readDisplayPrefs();

  function applyDisplayPrefs() {
    const root = document.documentElement;
    root.dataset.accent = displayPrefs.accent;
    root.dataset.textSize = displayPrefs.textSize;
    root.dataset.density = displayPrefs.density;
    root.classList.toggle("reduce-motion", displayPrefs.reduceMotion);
    root.classList.toggle("high-contrast", displayPrefs.highContrast);
    root.classList.toggle("hide-reactions", !displayPrefs.showReactions);
  }
  applyDisplayPrefs();
  preferenceRefreshers.push(() => {
    const previous = { ...displayPrefs };
    Object.assign(displayPrefs, readDisplayPrefs());
    applyDisplayPrefs();
    renderMessagePreview();
    if (renderedHistory.length && ["density", "clock24", "dataSaver"].some((key) => displayPrefs[key] !== previous[key])) rerenderMessages();
  });

  function formatMessageTime(time) {
    return new Date(Number(time)).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      ...(displayPrefs.clock24 ? { hour12: false } : {}),
    });
  }

  function setDisplayPref(key, value, rerender = false) {
    displayPrefs[key] = value;
    savePreference(key, value);
    applyDisplayPrefs();
    renderMessagePreview();
    if (rerender && renderedHistory.length) rerenderMessages();
  }

  function bindSegmented(container, getValue, onSelect) {
    const buttons = [...container.querySelectorAll("[data-value]")];
    const sync = () => {
      for (const button of buttons) {
        const selected = button.dataset.value === getValue();
        button.classList.toggle("active", selected);
        button.setAttribute("aria-checked", String(selected));
        button.tabIndex = selected ? 0 : -1;
      }
    };
    for (const button of buttons) {
      button.addEventListener("click", () => {
        onSelect(button.dataset.value);
        sync();
      });
      button.addEventListener("keydown", (e) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        const step = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : -1;
        const next = buttons[(buttons.indexOf(button) + step + buttons.length) % buttons.length];
        next.click();
        next.focus();
      });
    }
    sync();
    return sync;
  }

  function bindPrefSwitch(id, getValue, onChange) {
    const input = document.querySelector(`#${id}`);
    input.checked = getValue();
    input.addEventListener("change", () => onChange(input.checked));
    preferenceRefreshers.push(() => { input.checked = getValue(); });
    return input;
  }

  const accentGroup = document.querySelector("#settings-accent");
  for (const [name, color] of accentOptions) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.setAttribute("role", "radio");
    chip.className = "settings-chip";
    chip.dataset.value = name;
    const swatch = document.createElement("span");
    swatch.className = "settings-chip-swatch";
    swatch.style.background = color;
    chip.append(swatch, document.createTextNode(name));
    accentGroup.appendChild(chip);
  }
  preferenceRefreshers.push(bindSegmented(accentGroup, () => displayPrefs.accent, (value) => setDisplayPref("accent", value)));

  const backgroundSolidsList = document.querySelector("#settings-background-solids");
  const backgroundFlagsList = document.querySelector("#settings-background-flags");
  const backgroundGradientsList = document.querySelector("#settings-background-gradients");
  const backgroundSavedList = document.querySelector("#settings-background-saved");
  const backgroundMoreButton = document.querySelector("#settings-background-more-toggle");
  const backgroundMorePanel = document.querySelector("#settings-background-more");
  const backgroundEditButton = document.querySelector("#settings-background-edit");
  const backgroundNewButton = document.querySelector("#settings-background-new");
  const backgroundEditorEl = document.querySelector("#settings-background-editor");
  const backgroundPreview = document.querySelector("#settings-background-preview");
  const backgroundStops = document.querySelector("#settings-background-stops");
  const backgroundDeleteButton = document.querySelector("#settings-background-delete");
  const backgroundStrengthInput = document.querySelector("#settings-background-strength");
  const backgroundStrengthValue = document.querySelector("#settings-background-strength-value");
  const backgroundHint = document.querySelector("#settings-background-hint");
  let backgroundState = {
    background: window.INITIAL_BACKGROUND?.background ?? null,
    strength: window.INITIAL_BACKGROUND?.strength ?? 70,
    saved: [],
  };
  let backgroundEditor = null;

  const backgroundKey = (bg) => JSON.stringify(bg ? (bg.preset ? { preset: bg.preset } : { colors: bg.colors, direction: bg.direction }) : null);
  const backgroundEmit = (event, payload) => new Promise((resolve) => socket.emit(event, payload, resolve));

  function savedBackgroundInUse() {
    const key = backgroundKey(backgroundState.background);
    return backgroundState.saved.find((entry) => backgroundKey(entry) === key) || null;
  }

  function backgroundChip(bg, label) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.setAttribute("role", "radio");
    chip.className = "settings-chip";
    chip.dataset.backgroundKey = backgroundKey(bg);
    const swatch = document.createElement("span");
    swatch.className = "settings-chip-swatch";
    swatch.style.background = window.backgroundCss(bg) || "var(--bg)";
    chip.append(swatch, document.createTextNode(label));
    chip.addEventListener("click", () => selectBackground(bg));
    chip.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      const chips = [...chip.parentElement.querySelectorAll("[data-background-key]")];
      const step = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : -1;
      const next = chips[(chips.indexOf(chip) + step + chips.length) % chips.length];
      next.click();
      next.focus();
    });
    return chip;
  }

  function syncBackgroundPicker() {
    const key = backgroundKey(backgroundState.background);
    for (const group of document.querySelectorAll("#settings-background [role=radiogroup]")) {
      const chips = [...group.querySelectorAll("[data-background-key]")];
      const anyActive = chips.some((chip) => chip.dataset.backgroundKey === key);
      chips.forEach((chip, index) => {
        const selected = chip.dataset.backgroundKey === key;
        chip.classList.toggle("active", selected);
        chip.setAttribute("aria-checked", String(selected));
        chip.tabIndex = selected || (!anyActive && index === 0) ? 0 : -1;
      });
    }
    const inMore = !!backgroundMorePanel.querySelector(".active");
    backgroundMoreButton.classList.toggle("has-selection", inMore);
    const saved = savedBackgroundInUse();
    backgroundEditButton.parentElement.hidden = !backgroundState.background;
    backgroundEditButton.querySelector("span").textContent = saved ? "edit" : "edit a copy";
    backgroundStrengthInput.value = backgroundState.strength;
    backgroundStrengthInput.disabled = !backgroundState.background;
    backgroundStrengthValue.textContent = `${backgroundState.strength}%`;
  }

  function setBackgroundMoreOpen(open) {
    backgroundMorePanel.hidden = !open;
    backgroundMoreButton.setAttribute("aria-expanded", String(open));
    backgroundMoreButton.querySelector("i").className = `ti ti-chevron-${open ? "up" : "down"}`;
  }

  function renderBackgroundPicker() {
    backgroundSolidsList.replaceChildren(
      backgroundChip(null, "none"),
      ...(window.BACKGROUND_SOLIDS || []).map((solid) => backgroundChip({ preset: solid.value }, solid.label)),
    );
    const named = window.NAME_COLORS || [];
    backgroundFlagsList.replaceChildren(
      ...named.filter((color) => color.group === "main").map((color) => backgroundChip({ preset: color.value }, color.label)),
      backgroundMoreButton,
    );
    const moreList = document.createElement("div");
    moreList.className = "settings-chip-list";
    moreList.setAttribute("role", "radiogroup");
    moreList.setAttribute("aria-label", "more pride flags");
    moreList.append(...named.filter((color) => color.group === "flags").map((color) => backgroundChip({ preset: color.value }, color.label)));
    backgroundMorePanel.replaceChildren(moreList);
    backgroundGradientsList.replaceChildren(
      ...named.filter((color) => color.group === "gradients").map((color) => backgroundChip({ preset: color.value }, color.label)),
    );
    backgroundSavedList.replaceChildren(
      ...backgroundState.saved.map((entry, index) => backgroundChip({ colors: entry.colors, direction: entry.direction }, `custom ${index + 1}`)),
    );
    backgroundNewButton.disabled = backgroundState.saved.length >= 10;
    syncBackgroundPicker();
  }

  async function selectBackground(bg) {
    const previous = backgroundState.background;
    backgroundState.background = bg;
    backgroundHint.textContent = "";
    window.applySiteBackground(backgroundState);
    syncBackgroundPicker();
    const res = await backgroundEmit("setBackground", { background: bg });
    if (res?.success) return;
    backgroundState.background = previous;
    window.applySiteBackground(backgroundState);
    syncBackgroundPicker();
    backgroundHint.textContent = res?.error || "background not saved";
  }

  function backgroundStartFrom(bg) {
    if (!bg) return { colors: ["#8e2de2", "#ff6a88"], direction: "135deg" };
    if (!bg.preset) return { colors: [...bg.colors], direction: bg.direction };
    const solid = (window.BACKGROUND_SOLIDS || []).find((entry) => entry.value === bg.preset);
    if (solid) return { colors: [solid.color], direction: "180deg" };
    const gradient = (window.NAME_COLORS || []).find((entry) => entry.value === bg.preset)?.gradient || "";
    const colors = (gradient.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || [])
      .map((hex) => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex).toLowerCase())
      .slice(0, 5);
    return { colors: colors.length ? colors : ["#000000"], direction: "180deg" };
  }

  const syncBackgroundDirections = bindSegmented(
    document.querySelector("#settings-background-directions"),
    () => backgroundEditor?.direction,
    (value) => {
      backgroundEditor.direction = value;
      previewBackgroundEditor();
    },
  );

  function previewBackgroundEditor() {
    const draft = { colors: backgroundEditor.colors, direction: backgroundEditor.direction };
    backgroundPreview.style.background = window.backgroundCss(draft);
    window.applySiteBackground({ background: draft, strength: backgroundState.strength });
  }

  function renderBackgroundStops() {
    const items = backgroundEditor.colors.map((color, index) => {
      const stop = document.createElement("div");
      stop.className = "settings-background-stop";
      const input = document.createElement("input");
      input.type = "color";
      input.value = color;
      input.setAttribute("aria-label", `color ${index + 1}`);
      input.addEventListener("input", () => {
        backgroundEditor.colors[index] = input.value;
        previewBackgroundEditor();
      });
      stop.appendChild(input);
      if (backgroundEditor.colors.length > 1) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "settings-background-stop-remove";
        remove.setAttribute("aria-label", `remove color ${index + 1}`);
        remove.textContent = "×";
        remove.addEventListener("click", () => {
          backgroundEditor.colors.splice(index, 1);
          renderBackgroundStops();
        });
        stop.appendChild(remove);
      }
      return stop;
    });
    const add = document.createElement("button");
    add.type = "button";
    add.className = "settings-background-stop-add";
    add.setAttribute("aria-label", "add color");
    add.textContent = "+";
    add.disabled = backgroundEditor.colors.length >= 5;
    add.addEventListener("click", () => {
      backgroundEditor.colors.push(backgroundEditor.colors[backgroundEditor.colors.length - 1]);
      renderBackgroundStops();
    });
    backgroundStops.replaceChildren(...items, add);
    previewBackgroundEditor();
  }

  function openBackgroundEditor(start) {
    backgroundEditor = { colors: [...start.colors], direction: start.direction, id: start.id };
    backgroundEditorEl.hidden = false;
    backgroundDeleteButton.hidden = !start.id;
    backgroundHint.textContent = "";
    syncBackgroundDirections();
    renderBackgroundStops();
    backgroundStops.querySelector("input")?.focus();
  }

  function closeBackgroundEditor() {
    backgroundEditor = null;
    backgroundEditorEl.hidden = true;
    window.applySiteBackground(backgroundState);
    renderBackgroundPicker();
  }

  backgroundMoreButton.addEventListener("click", () => setBackgroundMoreOpen(backgroundMorePanel.hidden));
  backgroundNewButton.addEventListener("click", () => openBackgroundEditor(backgroundStartFrom(null)));
  backgroundEditButton.addEventListener("click", () => {
    const saved = savedBackgroundInUse();
    openBackgroundEditor(saved ? { ...saved } : backgroundStartFrom(backgroundState.background));
  });
  document.querySelector("#settings-background-cancel").addEventListener("click", closeBackgroundEditor);
  document.querySelector("#settings-background-save").addEventListener("click", async () => {
    const { colors, direction, id } = backgroundEditor;
    const res = await backgroundEmit("saveCustomBackground", { ...(id ? { id } : {}), colors, direction });
    if (!res?.success) {
      backgroundHint.textContent = res?.error || "background not saved";
      return;
    }
    backgroundState.saved = res.settings.saved;
    const entry = res.settings.saved.find((item) => item.id === res.id);
    closeBackgroundEditor();
    if (entry) await selectBackground({ colors: entry.colors, direction: entry.direction });
  });
  backgroundDeleteButton.addEventListener("click", async () => {
    const res = await backgroundEmit("deleteCustomBackground", { id: backgroundEditor.id });
    if (!res?.success) {
      backgroundHint.textContent = res?.error || "background not deleted";
      return;
    }
    backgroundState.saved = res.settings.saved;
    closeBackgroundEditor();
  });
  backgroundStrengthInput.addEventListener("input", () => {
    backgroundStrengthValue.textContent = `${backgroundStrengthInput.value}%`;
    document.documentElement.style.setProperty("--panel-alpha", String(backgroundStrengthInput.value / 100));
  });
  backgroundStrengthInput.addEventListener("change", async () => {
    const strength = Number(backgroundStrengthInput.value);
    const previous = backgroundState.strength;
    backgroundState.strength = strength;
    syncBackgroundPicker();
    const res = await backgroundEmit("setBackgroundStrength", { strength });
    if (res?.success) return;
    backgroundState.strength = previous;
    window.applySiteBackground(backgroundState);
    syncBackgroundPicker();
    backgroundHint.textContent = res?.error || "strength not saved";
  });
  function receiveBackgroundSettings(settings) {
    const savedChanged = JSON.stringify(settings.saved) !== JSON.stringify(backgroundState.saved);
    backgroundState = settings;
    if (backgroundEditor) return;
    window.applySiteBackground(backgroundState);
    if (savedChanged) renderBackgroundPicker();
    else syncBackgroundPicker();
  }

  socket.on("backgroundSettings", receiveBackgroundSettings);
  backgroundEmit("getBackgroundSettings", {}).then((res) => {
    if (res?.success) receiveBackgroundSettings(res.settings);
  });
  settingsPanel.addEventListener("settingsclose", () => {
    if (backgroundEditor) closeBackgroundEditor();
  });
  settingsPanel.addEventListener("settingssection", (e) => {
    if (backgroundEditor && e.detail !== "appearance") closeBackgroundEditor();
  });
  renderBackgroundPicker();
  preferenceRefreshers.push(
    bindSegmented(document.querySelector("#settings-text-size"), () => displayPrefs.textSize, (value) => setDisplayPref("textSize", value)),
    bindSegmented(document.querySelector("#settings-density"), () => displayPrefs.density, (value) => setDisplayPref("density", value, true)),
  );
  bindPrefSwitch("setting-clock24", () => displayPrefs.clock24, (value) => setDisplayPref("clock24", value, true));
  bindPrefSwitch("setting-show-reactions", () => displayPrefs.showReactions, (value) => setDisplayPref("showReactions", value));
  bindPrefSwitch("setting-data-saver", () => displayPrefs.dataSaver, (value) => setDisplayPref("dataSaver", value, true));
  bindPrefSwitch("setting-reduce-motion", () => displayPrefs.reduceMotion, (value) => setDisplayPref("reduceMotion", value));
  bindPrefSwitch("setting-high-contrast", () => displayPrefs.highContrast, (value) => setDisplayPref("highContrast", value));

  preferenceRefreshers.push(bindSegmented(document.querySelector("#settings-sound"), () => soundPrefs.sound, (value) => {
    soundPrefs.sound = value;
    savePreference("notificationSound", value);
    playNotificationSound(value);
  }));
  document.querySelector("#settings-sound-test").addEventListener("click", () => playNotificationSound(soundPrefs.sound));
  const volumeInput = document.querySelector("#setting-volume");
  const volumeValue = document.querySelector("#setting-volume-value");
  const showVolume = () => {
    volumeInput.value = soundPrefs.volume;
    volumeValue.textContent = `${soundPrefs.volume}%`;
  };
  showVolume();
  preferenceRefreshers.push(showVolume);
  volumeInput.addEventListener("input", () => {
    soundPrefs.volume = Number(volumeInput.value);
    savePreference("notificationVolume", soundPrefs.volume);
    showVolume();
  });
  volumeInput.addEventListener("change", () => playNotificationSound(soundPrefs.sound));

  const quietStart = document.querySelector("#setting-quiet-start");
  const quietEnd = document.querySelector("#setting-quiet-end");
  const saveQuietHours = () => savePreference("quietHours", JSON.stringify(quietHours));
  const syncQuietInputs = () => {
    quietStart.value = quietHours.start;
    quietEnd.value = quietHours.end;
    quietStart.disabled = !quietHours.enabled;
    quietEnd.disabled = !quietHours.enabled;
  };
  bindPrefSwitch("setting-quiet-hours", () => quietHours.enabled, (value) => {
    quietHours.enabled = value;
    saveQuietHours();
    syncQuietInputs();
  });
  syncQuietInputs();
  preferenceRefreshers.push(syncQuietInputs, renderMutedChannels);
  for (const [input, key] of [[quietStart, "start"], [quietEnd, "end"]]) {
    input.addEventListener("change", () => {
      if (!input.value) return;
      quietHours[key] = input.value;
      saveQuietHours();
    });
  }

  function renderMutedChannels() {
    const list = document.querySelector("#settings-muted-channels");
    const entries = [
      ...channelList.map((name) => ({ key: name, name: `#${name}`, locked: false })),
      ...sortedPrivateChannels().map((channel) => ({ key: `pc:${channel.id}`, name: channel.name, locked: true })),
    ];
    list.replaceChildren(...entries.map(({ key, name, locked }) => {
      const row = document.createElement("label");
      row.className = "settings-switch-row";
      const label = document.createElement("span");
      label.className = "settings-row-label";
      if (locked) {
        const lock = document.createElement("i");
        lock.className = "ti ti-lock channel-lock";
        lock.setAttribute("aria-hidden", "true");
        label.appendChild(lock);
      }
      label.appendChild(document.createTextNode(name));
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.className = "settings-switch";
      input.checked = mutedChannels.has(key);
      input.setAttribute("aria-label", `mute mentions in ${locked ? "private channel " : ""}${name}`);
      input.addEventListener("change", () => {
        if (input.checked) mutedChannels.add(key);
        else mutedChannels.delete(key);
        saveMutedChannels();
      });
      row.append(label, input);
      return row;
    }));
  }

  let renderedHistory = []; // for re-render on mode toggle
  let olderView = false;
  let missedMessages = 0;
  let keywords = [];
  let keywordRegex = null;
  let currentChannel = "main";
  let channelList = ["main"];
  let channelOptions = {};
  let currentDm = null;
  let dmConversations = [];
  let switchingDm = false;
  let viewRequest = 0;
  let accountMuted = false;
  let publicChatMuted = false;
  let sendPending = false;
  let latestDmSeq = 0;
  let lastReadSent = 0;
  let privateChannels = [];
  let privateInvites = [];
  let currentPrivate = null;
  let privateRank = null;
  let privatePermissions = {};
  let privateMembers = [];
  let privateChannelInvites = [];
  let pcSettingsChannel = null;
  let typingSent = false;

  function dmRequest(event, payload) {
    return new Promise((resolve, reject) => {
      socket.timeout(10000).emit(event, payload, (error, result) => {
        if (error || !result?.success) reject(new Error(result?.error || "connection interrupted; please try again"));
        else resolve(result);
      });
    });
  }
  function activeDm() { return dmConversations.find(c => c.id === currentDm); }
  function activePrivate() { return privateChannels.find(c => c.id === currentPrivate); }
  function updateDesktopTitle() {
    const conversation = activeDm();
    const privateChannel = activePrivate();
    document.documentElement.dataset.desktopTitle = conversation ? `@${conversation.peer.username}`
      : privateChannel ? privateChannel.name : `#${currentChannel}`;
  }
  function sortedPrivateChannels() { return [...privateChannels].sort((a, b) => a.name.localeCompare(b.name)); }
  function canPrivate(action) {
    return privateRank === "creator" || privateRank === "manager" || privatePermissions[action] === "everyone";
  }
  const SLOWMODE_LABELS = { 5: "5s", 10: "10s", 30: "30s", 60: "1m", 300: "5m", 900: "15m" };
  let slowmodeWait = null;
  let slowmodeTimer = null;

  function updateComposer() {
    const blocked = activeDm()?.blocked;
    const staff = ["mod", "admin", "owner"].includes(role);
    const readOnly = !currentDm && !currentPrivate && !staff && channelOptions[currentChannel]?.posting === "staff";
    const disabled = sendPending || switchingDm || accountMuted || readOnly ||
      (currentDm ? blocked : publicChatMuted && !staff);
    const input = document.querySelector("#message-input");
    input.placeholder = readOnly ? `only staff can post in #${currentChannel}` : "message";
    input.disabled = !!disabled;
    document.querySelector('#message-form button[type="submit"]').disabled = !!disabled || slowmodeRemaining() > 0;
    document.querySelector("#attach-btn").disabled = !!disabled;
    const pollBtn = document.querySelector("#poll-btn");
    pollBtn.hidden = !!(currentDm || currentPrivate);
    pollBtn.disabled = !!disabled || slowmodeRemaining() > 0;
    renderSlowmodeCountdown();
  }

  function channelSlowmode(name = currentChannel) {
    return Number(channelOptions[name]?.slowmode) || 0;
  }

  function skipsSlowmode() {
    return ["mod", "admin", "owner"].includes(role);
  }

  function slowmodeRemaining() {
    if (!slowmodeWait || currentDm || currentPrivate || slowmodeWait.channel !== currentChannel) return 0;
    return Math.max(0, Math.ceil((slowmodeWait.until - Date.now()) / 1000));
  }

  function startSlowmodeWait(channel, seconds) {
    slowmodeWait = { channel, until: Date.now() + seconds * 1000 };
    clearInterval(slowmodeTimer);
    slowmodeTimer = setInterval(() => {
      if (slowmodeRemaining() > 0) return renderSlowmodeCountdown();
      clearInterval(slowmodeTimer);
      slowmodeWait = null;
      updateComposer();
    }, 1000);
    updateComposer();
  }

  const bottomHints = document.querySelector("#bottom-hints");
  function syncBottomHints() {
    const empty = [...bottomHints.children].every((el) => el.hidden || el.style.display === "none" || !el.textContent.trim());
    if (bottomHints.hidden !== empty) bottomHints.hidden = empty;
  }
  new MutationObserver(syncBottomHints).observe(bottomHints, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden", "style"] });
  syncBottomHints();

  function renderSlowmodeCountdown() {
    const slowmode = currentDm || currentPrivate ? 0 : channelSlowmode();
    const indicator = document.querySelector("#slowmode-indicator");
    indicator.hidden = !slowmode;
    indicator.querySelector("span").textContent = slowmode
      ? skipsSlowmode() ? "slowmode immune" : `slowmode ${SLOWMODE_LABELS[slowmode] || `${slowmode}s`}`
      : "";
    const el = document.querySelector("#slowmode-countdown");
    const remaining = slowmodeRemaining();
    el.hidden = remaining === 0;
    el.textContent = remaining ? `you can send again in ${remaining}s` : "";
  }
  function makeBlockedAvatar(className = "") {
    const avatar = document.createElement("span");
    avatar.className = `${className} blocked-avatar`;
    avatar.setAttribute("aria-hidden", "true");
    const sign = document.createElement("i");
    sign.className = "ti ti-ban";
    avatar.appendChild(sign);
    return avatar;
  }
  function makeDmAvatar(peer) {
    if (peer.blockedByMe) return makeBlockedAvatar("dm-avatar");
    const avatar = document.createElement(peer.avatar ? "img" : "span");
    avatar.className = "dm-avatar" + (peer.avatar ? "" : " dm-avatar-placeholder");
    if (peer.avatar) {
      avatar.src = peer.avatar;
      avatar.alt = "";
    } else {
      avatar.textContent = (peer.username || "?")[0];
      avatar.style.backgroundColor = `hsl(${nameHash(peer.username || "?") % 360}, 55%, 38%)`;
      avatar.setAttribute("aria-hidden", "true");
    }
    window.applyAvatarRing(avatar, peer.avatarRing);
    return avatar;
  }
  function appendDmName(container, peer) {
    const name = document.createElement("span");
    name.className = "dm-name";
    name.textContent = peer.blockedByMe ? "blocked" : peer.username;
    if (peer.blockedByMe) name.classList.add("blocked-name");
    else applyFlagColor(name, nameColorFor(peer.color, peer.username, peer.handle));
    container.appendChild(name);
    if (peer.blockedByMe) return;
    if (peer.isOwner) {
      container.appendChild(makeBadge("https://cdn.chattm.app/verified_owner.png", 11,
        "this user is verified to be the owner of chat™"));
    } else if (peer.redVerified) {
      container.appendChild(makeRedCheckBadge(11));
    } else if (peer.verified) {
      container.appendChild(makeBadge("https://cdn.chattm.app/verified.png", 11,
        "this user has been verified"));
    }
  }
  function renderDmPeer(peer) {
    const button = document.querySelector("#dm-peer-btn");
    button.replaceChildren(makeDmAvatar(peer));
    const details = document.createElement("span");
    details.className = "dm-peer-details";
    const nameRow = document.createElement("span");
    nameRow.className = "dm-peer-name";
    appendDmName(nameRow, peer);
    const metadata = document.createElement("span");
    metadata.className = "dm-peer-meta";
    if (peer.blockedByMe) {
      details.append(nameRow);
      button.append(details);
      button.setAttribute("aria-label", "view blocked profile");
      return;
    }
    if (peer.pronouns) {
      const pronouns = document.createElement("span");
      pronouns.className = "dm-peer-pronouns";
      pronouns.textContent = peer.pronouns;
      metadata.append(pronouns, document.createTextNode(" · "));
    }
    const status = peer.online ? peer.status || "online" : "offline";
    const statusText = status === "offline" ? "Offline" : statusLabel(status);
    metadata.append(statusDot(status), document.createTextNode(statusText));
    details.append(nameRow, metadata);
    button.append(details);
    button.setAttribute("aria-label", `view ${peer.username}'s profile${peer.pronouns ? `, ${peer.pronouns}` : ""}, ${statusText}`);
  }
  function renderDmList() {
    refreshDrawerUnread();
    document.querySelector("#direct-messages").hidden = false;
    document.documentElement.classList.add("dm-enabled");
    const list = document.querySelector("#dm-list");
    list.replaceChildren();
    if (!dmConversations.length) {
      const empty = document.createElement("p");
      empty.className = "dm-empty";
      empty.textContent = "start a DM from a profile";
      list.appendChild(empty);
    }
    for (const conversation of dmConversations) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "channel-item dm-item" + (conversation.id === currentDm ? " active" : "");
      item.setAttribute("aria-label", `${conversation.blockedByMe ? "blocked" : conversation.peer.username}${conversation.unread ? `, ${conversation.unread} unread messages` : ""}`);
      item.appendChild(makeDmAvatar(conversation.peer));
      appendDmName(item, conversation.peer);
      if (conversation.unread) {
        const badge = document.createElement("span");
        badge.className = "dm-unread";
        badge.textContent = conversation.unread > 99 ? "99+" : conversation.unread;
        item.appendChild(badge);
      }
      item.addEventListener("click", () => {
        closeDrawers();
        switchDm(conversation.id);
      });
      list.appendChild(item);
    }
    const conversation = activeDm();
    document.querySelector("#dm-header").hidden = !conversation;
    if (conversation) {
      renderDmPeer(conversation.peer);
      updateDesktopTitle();
      document.querySelector("#dm-block-status").textContent = conversation.blocked ? "messaging is blocked" : "";
      const peer = conversation.peer;
      mentionCandidates = conversation.blockedByMe || !peer.handle ? [] : [{ handle: peer.handle, name: peer.username,
        avatar: peer.avatar, color: peer.color, online: !!peer.online, status: peer.status, customStatus: peer.customStatus ?? null }];
    }
    updateTabTitle();
    renderBlockedUsers();
    updateComposer();
  }
  function showMessageSkeleton() {
    const ul = document.querySelector("#chat-pane > ul");
    ul.replaceChildren(...[62, 38, 80, 45, 70, 30].map((width) => {
      const li = document.createElement("li");
      li.className = "msg-skeleton";
      li.setAttribute("aria-hidden", "true");
      li.style.setProperty("--skeleton-width", `${width}%`);
      const avatar = document.createElement("span");
      avatar.className = "msg-skeleton-avatar";
      const lines = document.createElement("span");
      lines.className = "msg-skeleton-lines";
      lines.append(document.createElement("span"), document.createElement("span"));
      li.append(avatar, lines);
      return li;
    }));
  }

  function renderEmptyState() {
    const ul = document.querySelector("#chat-pane > ul");
    ul.querySelector(":scope > .list-empty")?.remove();
    if (ul.querySelector(":scope > li[data-id], :scope > .msg-skeleton")) return;
    const li = document.createElement("li");
    li.className = "list-empty";
    const icon = document.createElement("i");
    icon.setAttribute("aria-hidden", "true");
    const title = document.createElement("p");
    title.className = "list-empty-title";
    const hint = document.createElement("p");
    hint.className = "list-empty-hint";
    const conversation = currentDm && dmConversations.find((c) => c.id === currentDm);
    const privateChannel = !currentDm && activePrivate();
    if (currentDm) {
      icon.className = "ti ti-message-circle";
      title.textContent = `this is the start of your conversation with ${conversation && !conversation.blockedByMe ? conversation.peer.username : "them"}`;
      hint.textContent = "only the two of you can see these messages";
    } else if (privateChannel) {
      icon.className = "ti ti-lock";
      title.textContent = `this is the start of ${privateChannel.name}`;
      hint.textContent = "only members of this private channel can see it";
    } else {
      icon.className = "ti ti-hash";
      title.textContent = `this is the start of #${currentChannel}`;
      hint.textContent = channelOptions[currentChannel]?.posting === "staff"
        ? "only staff can post here"
        : "be the first to say something";
    }
    li.append(icon, title, hint);
    ul.appendChild(li);
  }

  if (!document.querySelector("#chat-pane > ul > li[data-id]")) showMessageSkeleton();

  function renderHistory(messages) {
    document.querySelector("ul").replaceChildren();
    renderedHistory = messages;
    lastMsgMeta = null;
    atBottom = false;
    messages.forEach(renderMessage);
    atBottom = true;
    msgList.scrollTop = msgList.scrollHeight;
    renderEmptyState();
  }
  function resetConversationUi() {
    closeEditor();
    setOlderView(false);
    if (searchInput.value.trim()) closeSearch();
    else collapseSearch();
    pinnedMessage = null;
    renderPinnedBar();
    cancelReply();
    clearTimeout(typeTimeout);
    typingUsers.clear();
    updateTypingIndicator();
    document.querySelector("#message-context-menu").classList.remove("open");
    hideSuggestion();
  }
  function markDmRead() {
    if (!currentDm || switchingDm || document.hidden || !document.hasFocus() || latestDmSeq <= lastReadSent) return;
    const conversationId = currentDm;
    const seq = latestDmSeq;
    lastReadSent = seq;
    dmRequest("dmRead", { conversationId, seq }).catch(() => {
      if (currentDm === conversationId && lastReadSent === seq) lastReadSent = 0;
    });
  }
  async function switchDm(id) {
    if (currentDm === id && !switchingDm) { markDmRead(); return; }
    closePcSettings();
    const request = ++viewRequest;
    switchingDm = true;
    emitTyping(false);
    updateComposer();
    try {
      const result = await dmRequest("dmSwitch", { conversationId: id });
      if (request !== viewRequest) return;
      if (!dmConversations.some(c => c.id === id)) dmConversations.push(result.conversation);
      currentDm = id;
      currentPrivate = null;
      privateRank = null;
      switchingDm = false;
      latestDmSeq = result.conversation.latestSeq;
      lastReadSent = 0;
      resetConversationUi();
      document.documentElement.classList.add("dm-view");
      renderHistory(result.messages);
      renderChannels();
      renderDmList();
      markDmRead();
    } catch (error) {
      if (request !== viewRequest) return;
      switchingDm = false;
      updateComposer();
      showToast(error.message, "error");
    }
  }
  function emitTyping(typing) {
    if (typingSent === typing) return;
    typingSent = typing;
    if (currentDm) {
      dmRequest("dmTyping", { conversationId: currentDm, typing }).catch(() => {});
    } else if (currentPrivate) {
      dmRequest("pcTyping", { channelId: currentPrivate, typing }).catch(() => {});
    } else if (!switchingDm) socket.emit(typing ? "typing" : "stopTyping");
  }
  socket.on("dmList", conversations => {
    dmConversations = conversations;
    renderDmList();
  });
  socket.on("dmHistory", ({ conversationId, messages }) => {
    if (conversationId !== currentDm || switchingDm) return;
    renderHistory(messages);
  });
  socket.on("blockStateChanged", () => {
    typingUsers.clear();
    updateTypingIndicator();
    refreshProfileView();
  });
  socket.on("dmMessage", message => {
    if (message.conversationId === currentDm && !switchingDm) {
      if (!renderedHistory.some(m => m.id === message.id)) {
        renderedHistory.push(message);
        renderMessage(message);
      }
      latestDmSeq = Math.max(latestDmSeq, message.seq);
      markDmRead();
    }
    if (!message.mine && (message.conversationId !== currentDm || document.hidden || !document.hasFocus())) {
      if (notificationPrefs.soundDms && alertsAllowed()) beep();
      const sender = dmConversations.find(c => c.id === message.conversationId)?.peer.username || message.username;
      notifyBackground(`${sender} sent you a message`, message.text || "sent an attachment",
        () => switchDm(message.conversationId));
    }
  });
  socket.on("dmDeleted", ({ conversationId, messageId }) => {
    if (conversationId !== currentDm || switchingDm) return;
    renderedHistory = renderedHistory.filter(m => m.id !== messageId).map(m =>
      m.replyTo?.id === messageId ? { ...m, replyTo: { id: messageId, deleted: true } } : m);
    if (replyingTo?.id === messageId) cancelReply();
    renderHistory(renderedHistory);
  });
  socket.on("dmTyping", ({ conversationId, username: name, typing }) => {
    if (conversationId !== currentDm || switchingDm) return;
    if (typing) typingUsers.add(name); else typingUsers.delete(name);
    updateTypingIndicator();
  });
  socket.on("disconnect", () => {
    closePcSettings();
    currentDm = null;
    currentPrivate = null;
    privateRank = null;
    typingSent = false;
    switchingDm = false;
    viewRequest++;
    dmConversations = [];
    privateChannels = [];
    privateInvites = [];
    document.documentElement.classList.remove("dm-view");
    renderDmList();
    renderChannels();
    renderChannelHeader();
    // Do not leave private content displayed after a revoked connection.
    renderHistory([]);
  });
  window.addEventListener("focus", markDmRead);
  document.addEventListener("visibilitychange", markDmRead);
  document.querySelector("#dm-peer-btn").addEventListener("click", event => {
    event.stopPropagation();
    if (activeDm()) openProfile(activeDm().peer.handle || activeDm().peer.username);
  });
  function confirmBlock(targetUsername, returnFocus = null) {
    const dialog = document.querySelector("#block-dialog");
    const form = document.querySelector("#block-confirm-form");
    const cancel = document.querySelector("#block-dialog-cancel");
    const close = document.querySelector("#block-dialog-close");
    document.querySelector("#block-target-summary").textContent = `blocking ${targetUsername}`;
    return new Promise(resolve => {
      function finish(confirmed) {
        form.removeEventListener("submit", onConfirm);
        cancel.removeEventListener("click", onCancel);
        close.removeEventListener("click", onCancel);
        dialog.removeEventListener("cancel", onCancel);
        dialog.close();
        returnFocus?.focus();
        resolve(confirmed);
      }
      function onConfirm(event) { event.preventDefault(); finish(true); }
      function onCancel(event) { event.preventDefault(); finish(false); }
      form.addEventListener("submit", onConfirm);
      cancel.addEventListener("click", onCancel);
      close.addEventListener("click", onCancel);
      dialog.addEventListener("cancel", onCancel);
      dialog.showModal();
      cancel.focus();
    });
  }

  const tooltipsSwitch = document.querySelector("#setting-tooltips");
  let tooltipsHidden = localStorage.getItem("tooltipsHidden") === "true";

  function applyTooltips() {
    document.documentElement.classList.toggle("no-tooltips", tooltipsHidden);
    tooltipsSwitch.checked = tooltipsHidden;
  }

  applyTooltips();
  tooltipsSwitch.addEventListener("change", () => {
    tooltipsHidden = tooltipsSwitch.checked;
    savePreference("tooltipsHidden", tooltipsHidden);
    applyTooltips();
  });
  preferenceRefreshers.push(() => {
    tooltipsHidden = localStorage.getItem("tooltipsHidden") === "true";
    applyTooltips();
  });

  const charCounterSwitch = document.querySelector("#setting-char-counter")
  const charCounterEl = document.querySelector("#char-counter")
  let showCharCounter = localStorage.getItem("showCharCounter") !== "false"
  const MAX_MESSAGE_LENGTH = 2000

  function applyCharCounter() {
    charCounterSwitch.checked = showCharCounter
    updateCharCounter()
  }

  function updateCharCounter() {
    const len = document.querySelector("#message-input").value.length
    charCounterEl.style.display = showCharCounter && len > MAX_MESSAGE_LENGTH * 0.9 ? "block" : "none"
    if (charCounterEl.style.display === "none") return
    charCounterEl.textContent = `${len}/${MAX_MESSAGE_LENGTH}`
    charCounterEl.classList.toggle("char-counter-warn", len > MAX_MESSAGE_LENGTH * 0.9)
    charCounterEl.classList.toggle("char-counter-over", len > MAX_MESSAGE_LENGTH)
  }

  applyCharCounter()
  charCounterSwitch.addEventListener('change', () => {
    showCharCounter = charCounterSwitch.checked
    savePreference('showCharCounter', showCharCounter)
    applyCharCounter()
  })
  preferenceRefreshers.push(() => {
    showCharCounter = localStorage.getItem('showCharCounter') !== 'false'
    applyCharCounter()
  })

  function showToast(message, type = 'info', onClick = null) {
    const container = document.querySelector('#toast-container');
    const toast = document.createElement(onClick ? 'button' : 'div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    if (onClick) {
      toast.type = 'button';
      toast.addEventListener('click', () => {
        toast.remove();
        onClick();
      });
    }
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      toast.style.transition = 'opacity 0.2s, transform 0.2s';
      setTimeout(() => toast.remove(), 200);
    }, onClick ? 7000 : 3000);
  }

  // avatar
  const avatarInput = document.querySelector("#avatar-input");

  socket.on("savedAvatar", (url) => {
    myAvatar = url;
    updateProfileBtn();
    if (isProfileOpenFor(username)) refreshProfileView();
    refreshAccountSettings();
  });

  // Profile pictures are stored in Clerk. Grab the clerk-js instance that
  // index.html loads (it's ready well before anyone edits their profile).
  async function getClerk() {
    for (let i = 0; i < 100; i++) {
      if (window.Clerk && window.Clerk.loaded && window.Clerk.user)
        return window.Clerk;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("clerk not ready");
  }

  let pendingAvatar = undefined;
  let pendingAvatarUrl = null;

  avatarInput.addEventListener("change", () => {
    const file = avatarInput.files[0];
    if (!file) return;
    avatarInput.value = "";
    if (pendingAvatarUrl) URL.revokeObjectURL(pendingAvatarUrl);
    pendingAvatar = file;
    pendingAvatarUrl = URL.createObjectURL(file);
    renderAccountAvatar();
    profileFormChanged();
  });

  const accountFields = {
    username: document.querySelector("#settings-username"),
    handle: document.querySelector("#settings-handle"),
    pronouns: document.querySelector("#settings-pronouns"),
    bio: document.querySelector("#settings-bio"),
  };
  const accountSave = document.querySelector("#settings-profile-save");
  const accountReset = document.querySelector("#settings-profile-reset");
  const accountState = document.querySelector("#settings-profile-state");

  function renderAccountAvatar() {
    const wrap = document.querySelector("#settings-avatar");
    const url = pendingAvatar === undefined ? myAvatar : pendingAvatar ? pendingAvatarUrl : null;
    if (url) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      wrap.replaceChildren(img);
    } else {
      const placeholder = document.createElement("span");
      placeholder.textContent = (accountFields.username.value || username || "?")[0];
      placeholder.style.backgroundColor = `hsl(${nameHash(username) % 360}, 55%, 38%)`;
      wrap.replaceChildren(placeholder);
    }
    document.querySelector("#settings-avatar-change").disabled = false;
    document.querySelector("#settings-avatar-remove").hidden = !url;
  }

  let accountFormLoaded = false;

  const THEME_DEFAULT_TOP = "#6a4c93";
  const THEME_DEFAULT_BOTTOM = "#1d1a2b";
  const themeTopInput = document.querySelector("#settings-theme-top");
  const themeBottomInput = document.querySelector("#settings-theme-bottom");
  const themePresetList = document.querySelector("#settings-theme-presets");
  const bannerPicker = document.querySelector("#settings-banner-picker");
  const bannerImage = document.querySelector("#settings-banner-image");
  const bannerFocusDot = document.querySelector("#settings-banner-focus");
  const bannerInput = document.querySelector("#settings-banner-input");
  const bannerChange = document.querySelector("#settings-banner-change");
  const bannerRemove = document.querySelector("#settings-banner-remove");
  const profilePreview = document.querySelector("#settings-profile-preview");
  const BANNER_MAX_BYTES = 5 * 1024 * 1024;
  let pendingTheme = null;
  let pendingFocus = { x: 50, y: 50 };
  let bannerUploading = false;

  function themeKey(theme) {
    if (!theme) return "none";
    if (theme.preset) return `preset:${theme.preset}`;
    return `colors:${theme.top}:${theme.bottom}`;
  }

  function themeChanged() {
    return themeKey(pendingTheme) !== themeKey(myTheme);
  }

  function focusChanged() {
    return !!myBanner && (pendingFocus.x !== myBanner.focusX || pendingFocus.y !== myBanner.focusY);
  }

  function accountDirty() {
    if (!accountFormLoaded) return false;
    if (pendingAvatar !== undefined) return true;
    return accountFields.username.value.trim() !== username ||
      accountFields.handle.value.trim().replace(/^@/, "").toLowerCase() !== (handle || "") ||
      accountFields.pronouns.value.trim() !== myPronouns ||
      accountFields.bio.value.trim() !== myBio ||
      themeChanged() ||
      nameplatePicker.value !== myNameplate ||
      ringPicker.value !== myAvatarRing ||
      nameColorChanged() ||
      badgeChanged() ||
      focusChanged();
  }

  function nameColorChanged() {
    return pendingColor() !== (myColor?.toLowerCase() || null);
  }

  function badgeChanged() {
    return unlockedBadges()[pendingBadge] && pendingBadge !== (myShownBadge() ?? "none");
  }

  let accountStateTimer = null;

  function setAccountState(text, isError = false) {
    clearTimeout(accountStateTimer);
    accountState.textContent = text;
    document.querySelector("#settings-profile-bar").hidden = !text;
    if (["saved", "banner updated", "banner removed"].includes(text)) {
      accountStateTimer = setTimeout(() => {
        setAccountState("");
        updateAccountDirty();
      }, 1500);
    }
    accountState.classList.toggle("settings-state-error", isError);
  }

  function updateAccountDirty() {
    const dirty = accountDirty();
    accountSave.disabled = !dirty || bannerUploading;
    accountReset.disabled = !dirty || bannerUploading;
    if (bannerUploading || accountState.textContent === "saved") return;
    if (dirty) setAccountState("unsaved changes");
    else if (accountState.textContent === "unsaved changes") setAccountState("");
  }

  function profileFormChanged() {
    updateAccountDirty();
    renderProfilePreview();
  }

  function renderBannerControls() {
    const hasBanner = !!myBanner;
    bannerPicker.hidden = !hasBanner;
    document.querySelector("#settings-banner-hint").hidden = !hasBanner;
    document.querySelector("#settings-banner-empty").hidden = hasBanner;
    if (hasBanner && bannerImage.getAttribute("src") !== myBanner.url) bannerImage.src = myBanner.url;
    if (!hasBanner) bannerImage.removeAttribute("src");
    bannerChange.disabled = bannerUploading;
    bannerRemove.hidden = !hasBanner;
    bannerRemove.disabled = bannerUploading;
    placeFocusDot();
  }

  function placeFocusDot() {
    bannerFocusDot.style.left = `${pendingFocus.x}%`;
    bannerFocusDot.style.top = `${pendingFocus.y}%`;
    bannerPicker.setAttribute("aria-valuenow", String(pendingFocus.x));
    bannerPicker.setAttribute("aria-valuetext", `${pendingFocus.x}% across, ${pendingFocus.y}% down`);
  }

  function clampPercent(value) {
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  function setBannerFocus(x, y) {
    pendingFocus = { x: clampPercent(x), y: clampPercent(y) };
    placeFocusDot();
    const banner = profilePreview.querySelector(".profile-banner.has-image");
    if (banner) banner.style.backgroundPosition = `${pendingFocus.x}% ${pendingFocus.y}%`;
    updateAccountDirty();
  }

  function focusFromPointer(event) {
    const rect = bannerImage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setBannerFocus(((event.clientX - rect.left) / rect.width) * 100, ((event.clientY - rect.top) / rect.height) * 100);
  }

  bannerPicker.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    bannerPicker.setPointerCapture(event.pointerId);
    bannerPicker.focus();
    focusFromPointer(event);
  });
  bannerPicker.addEventListener("pointermove", (event) => {
    if (bannerPicker.hasPointerCapture(event.pointerId)) focusFromPointer(event);
  });
  bannerPicker.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 1 : 5;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (event.key === "Home") {
      event.preventDefault();
      setBannerFocus(50, 50);
      return;
    }
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setBannerFocus(pendingFocus.x + move[0], pendingFocus.y + move[1]);
  });

  function finishBannerUpload(error, url) {
    bannerUploading = false;
    if (!error) myBanner = { url, focusX: myBanner?.focusX ?? 50, focusY: myBanner?.focusY ?? 50 };
    renderBannerControls();
    profileFormChanged();
    setAccountState(error || "banner updated", !!error);
  }

  function uploadBanner(file) {
    if (file.size > BANNER_MAX_BYTES) {
      setAccountState("banner must be 5 MB or smaller", true);
      return;
    }
    bannerUploading = true;
    renderBannerControls();
    updateAccountDirty();
    setAccountState("uploading banner… 0%");
    const form = new FormData();
    form.append("file", file);
    const request = new XMLHttpRequest();
    request.open("POST", "/upload?banner=1");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) setAccountState(`uploading banner… ${Math.round((event.loaded / event.total) * 100)}%`);
    });
    request.addEventListener("load", () => {
      let result = {};
      try {
        result = JSON.parse(request.responseText);
      } catch {}
      if (request.status >= 200 && request.status < 300 && typeof result.url === "string") finishBannerUpload(null, result.url);
      else finishBannerUpload(typeof result.error === "string" ? result.error : "couldn't upload banner");
    });
    request.addEventListener("error", () => finishBannerUpload("couldn't upload banner, check your connection"));
    request.send(form);
  }

  bannerChange.addEventListener("click", () => bannerInput.click());
  bannerInput.addEventListener("change", () => {
    const file = bannerInput.files[0];
    bannerInput.value = "";
    if (file) uploadBanner(file);
  });
  bannerRemove.addEventListener("click", () => {
    if (!myBanner || bannerUploading) return;
    socket.emit("removeBanner");
    myBanner = null;
    renderBannerControls();
    profileFormChanged();
    setAccountState("banner removed");
    bannerChange.focus();
  });

  function themeOption(value, label, swatchBackground, className) {
    const option = document.createElement("button");
    option.type = "button";
    option.setAttribute("role", "radio");
    option.className = className;
    option.dataset.value = value;
    option.title = label;
    const swatch = document.createElement("span");
    swatch.className = className === "settings-theme-swatch" ? "settings-theme-swatch-fill" : "settings-chip-swatch";
    if (swatchBackground) swatch.style.background = swatchBackground;
    option.appendChild(swatch);
    if (className === "settings-theme-swatch") option.setAttribute("aria-label", label);
    else option.appendChild(document.createTextNode(label));
    option.addEventListener("click", () => {
      if (value === "none") pendingTheme = null;
      else if (value === "custom") pendingTheme = { top: themeTopInput.value, bottom: themeBottomInput.value, preset: null };
      else pendingTheme = { top: null, bottom: null, preset: value };
      renderThemeControls();
      profileFormChanged();
    });
    return option;
  }

  function buildThemePresets() {
    const head = document.createElement("div");
    head.className = "settings-chip-list";
    head.append(
      themeOption("none", "no theme", null, "settings-chip settings-theme-none"),
      themeOption("custom", "custom colors", null, "settings-chip settings-theme-custom"),
      document.querySelector("#settings-theme-colors"),
    );
    const groups = [
      ["pride flags", (color) => color.group === "main" || color.group === "flags"],
      ["gradients", (color) => color.group === "gradients"],
    ];
    themePresetList.replaceChildren(head, ...groups.flatMap(([title, match]) => {
      const presets = nameColors.filter((color) => match(color) && color.gradient);
      if (!presets.length) return [];
      const heading = document.createElement("span");
      heading.className = "settings-field-label";
      heading.textContent = title;
      const list = document.createElement("div");
      list.className = "settings-theme-swatches";
      list.append(...presets.map((color) =>
        themeOption(color.value, color.label, themeBackground({ preset: color.value }, nameColors), "settings-theme-swatch")));
      return [heading, list];
    }));
  }

  function renderThemeControls() {
    if (!themePresetList.children.length) buildThemePresets();
    const selected = !pendingTheme ? "none" : pendingTheme.preset || "custom";
    document.querySelector("#settings-theme-colors").classList.toggle("is-inactive", selected !== "custom");
    const customSwatch = themePresetList.querySelector(".settings-theme-custom .settings-chip-swatch");
    if (customSwatch) customSwatch.style.background = `linear-gradient(180deg, ${themeTopInput.value}, ${themeBottomInput.value})`;
    for (const option of themePresetList.querySelectorAll("[role='radio']")) {
      const active = option.dataset.value === selected;
      option.classList.toggle("active", active);
      option.setAttribute("aria-checked", String(active));
    }
  }

  for (const input of [themeTopInput, themeBottomInput]) {
    input.addEventListener("input", () => {
      pendingTheme = { top: themeTopInput.value, bottom: themeBottomInput.value, preset: null };
      renderThemeControls();
      profileFormChanged();
    });
  }

  function createStylePicker(id, noneLabel, makeSwatch) {
    const left = document.querySelector(`#settings-${id}-left`);
    const right = document.querySelector(`#settings-${id}-right`);
    const colors = document.querySelector(`#settings-${id}-colors`);
    const list = document.querySelector(`#settings-${id}-options`);
    const customValue = () => `custom:${left.value}:${right.value}`;

    const picker = {
      value: null,
      load(value) {
        picker.value = value;
        if (value?.startsWith("custom:")) [, left.value, right.value] = value.split(":");
        render();
      },
    };

    function choose(value) {
      picker.value = value;
      render();
      profileFormChanged();
    }

    function makeOption(value, label, swatch) {
      const option = document.createElement("button");
      option.type = "button";
      option.setAttribute("role", "radio");
      option.className = swatch ? `settings-${id}-option` : "settings-chip";
      option.dataset.value = value;
      option.title = label;
      if (swatch) {
        option.setAttribute("aria-label", label);
        option.append(swatch);
      } else option.textContent = label;
      option.addEventListener("click", () => choose(value === "none" ? null : value === "custom" ? customValue() : value));
      return option;
    }

    function build() {
      const head = document.createElement("div");
      head.className = "settings-chip-list";
      head.append(makeOption("none", noneLabel), makeOption("custom", "custom colors"), colors);
      const groups = [
        ["pride flags", nameColors.filter((color) => color.value.startsWith("flag:"))],
        ["gradients", nameColors.filter((color) => color.group === "gradients")],
      ];
      list.replaceChildren(head, ...groups.flatMap(([title, styles]) => {
        const heading = document.createElement("span");
        heading.className = "settings-field-label";
        heading.textContent = title;
        const options = document.createElement("div");
        options.className = `settings-${id}-grid`;
        options.append(...styles.map((style) => makeOption(style.value, style.label, makeSwatch(style.value))));
        return [heading, options];
      }));
    }

    function render() {
      if (!list.children.length) build();
      const selected = !picker.value ? "none" : picker.value.startsWith("custom:") ? "custom" : picker.value;
      colors.classList.toggle("is-inactive", selected !== "custom");
      for (const option of list.querySelectorAll("[role='radio']")) {
        const active = option.dataset.value === selected;
        option.classList.toggle("active", active);
        option.setAttribute("aria-checked", String(active));
      }
    }

    for (const input of [left, right]) input.addEventListener("input", () => choose(customValue()));
    return picker;
  }

  const nameplatePicker = createStylePicker("nameplate", "no nameplate", window.makeNameplate);
  const ringPicker = createStylePicker("ring", "no ring", (value) => {
    const swatch = document.createElement("span");
    swatch.className = "settings-ring-swatch";
    window.applyAvatarRing(swatch, value);
    return swatch;
  });

  function renderNameplatePreview() {
    const kind = previewBadgeKind();
    document.querySelector("#settings-nameplate-preview").replaceChildren(makeUserlistEntry({
      username: accountFields.username.value.trim() || username,
      handle,
      avatar: pendingAvatar === undefined ? myAvatar : pendingAvatar ? pendingAvatarUrl : null,
      color: pendingColor(),
      online: true,
      status: myStatus === "invisible" ? "offline" : myStatus,
      customStatus: myCustomStatus,
      isOwner: kind === "owner",
      redVerified: kind === "red",
      verified: kind === "verified",
      nameplate: nameplatePicker.value,
      avatarRing: ringPicker.value,
    }));
  }

  function resetAccountForm() {
    if (pendingAvatarUrl) URL.revokeObjectURL(pendingAvatarUrl);
    pendingAvatar = undefined;
    pendingAvatarUrl = null;
    accountFields.username.value = username;
    accountFields.handle.value = handle || "";
    accountFields.pronouns.value = myPronouns;
    accountFields.bio.value = myBio;
    pendingTheme = myTheme ? { top: myTheme.top, bottom: myTheme.bottom, preset: myTheme.preset } : null;
    pendingFocus = { x: myBanner?.focusX ?? 50, y: myBanner?.focusY ?? 50 };
    themeTopInput.value = pendingTheme?.top || THEME_DEFAULT_TOP;
    themeBottomInput.value = pendingTheme?.bottom || THEME_DEFAULT_BOTTOM;
    accountFormLoaded = true;
    renderAccountAvatar();
    renderBannerControls();
    renderThemeControls();
    nameplatePicker.load(myNameplate);
    ringPicker.load(myAvatarRing);
    renderColorSettings();
    renderBadgeSettings();
    renderCustomStatusSettings();
    profileFormChanged();
  }

  for (const field of Object.values(accountFields)) field.addEventListener("input", profileFormChanged);
  accountReset.addEventListener("click", () => {
    resetAccountForm();
    setAccountState("");
  });
  document.querySelector("#settings-avatar-change").addEventListener("click", () => avatarInput.click());
  document.querySelector("#settings-avatar-remove").addEventListener("click", () => {
    if (pendingAvatarUrl) URL.revokeObjectURL(pendingAvatarUrl);
    pendingAvatarUrl = null;
    pendingAvatar = myAvatar ? null : undefined;
    renderAccountAvatar();
    profileFormChanged();
  });

  accountSave.addEventListener("click", async () => {
    if (!accountDirty()) return;
    accountSave.disabled = true;
    accountReset.disabled = true;
    setAccountState("saving…");
    const newName = accountFields.username.value.trim();
    const newHandle = accountFields.handle.value.trim().replace(/^@/, "").toLowerCase();
    const newPronouns = accountFields.pronouns.value.trim();
    const newBio = accountFields.bio.value.trim();
    if (newName && newName !== username) socket.emit("setUsername", newName);
    if (newHandle && newHandle !== handle) socket.emit("setHandle", newHandle);
    if (newPronouns !== myPronouns) socket.emit("setPronouns", newPronouns);
    if (newBio !== myBio) socket.emit("setBio", newBio);
    const appearance = {};
    if (themeChanged()) {
      if (!pendingTheme) appearance.theme = null;
      else if (pendingTheme.preset) appearance.theme = { preset: pendingTheme.preset };
      else appearance.theme = { top: pendingTheme.top, bottom: pendingTheme.bottom };
    }
    if (nameplatePicker.value !== myNameplate) appearance.nameplate = nameplatePicker.value;
    if (ringPicker.value !== myAvatarRing) appearance.avatarRing = ringPicker.value;
    if (focusChanged()) appearance.bannerFocus = { x: pendingFocus.x, y: pendingFocus.y };
    if (nameColorChanged()) socket.emit("setColor", pendingColor());
    if (badgeChanged()) socket.emit("setBadgeDisplay", pendingBadge);
    if (Object.keys(appearance).length) socket.emit("setProfileAppearance", appearance);
    let failed = false;
    if (pendingAvatar !== undefined) {
      try {
        const clerk = await getClerk();
        await clerk.user.setProfileImage({ file: pendingAvatar });
        socket.emit("refreshAvatar");
      } catch {
        failed = true;
        showToast("couldn't update profile picture", "error");
      }
    }
    if (pendingAvatarUrl) URL.revokeObjectURL(pendingAvatarUrl);
    pendingAvatar = undefined;
    pendingAvatarUrl = null;
    renderAccountAvatar();
    setAccountState(failed ? "picture not saved" : "saved", failed);
  });

  const nameColors = window.NAME_COLORS || [];
  const extraColorGroups = [["flags", "pride flags"], ["gradients", "gradients"]];
  const colorMoreButton = document.querySelector("#settings-color-more-toggle");
  const colorMorePanel = document.querySelector("#settings-color-more");
  const isNamedColor = (value) => !!value && Object.hasOwn(flags, value);

  function colorChip(value, label) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.setAttribute("role", "radio");
    chip.className = "settings-chip";
    if (value) chip.dataset.value = value;
    const swatch = document.createElement("span");
    swatch.className = "settings-chip-swatch";
    swatch.style.background = value ? flags[value] : getNameColor(username, handle);
    chip.append(swatch, document.createTextNode(label));
    chip.addEventListener("click", () => {
      pendingChip = value;
      colorInput.value = "";
      const fromPanel = !colorMorePanel.hidden && colorMorePanel.contains(chip);
      setColorMoreOpen(false);
      renderColorPreview();
      if (fromPanel) colorMoreButton.focus();
    });
    return chip;
  }

  function renderColorMoreButton() {
    const selected = nameColors.find((color) => color.value === pendingChip && color.group !== "main");
    const chevron = document.createElement("i");
    chevron.className = `ti ti-chevron-${colorMorePanel.hidden ? "down" : "up"}`;
    chevron.setAttribute("aria-hidden", "true");
    const parts = [];
    if (selected) {
      const swatch = document.createElement("span");
      swatch.className = "settings-chip-swatch";
      swatch.style.background = selected.gradient;
      parts.push(swatch, document.createTextNode(selected.label));
    } else {
      parts.push(document.createTextNode("more"));
    }
    colorMoreButton.replaceChildren(...parts, chevron);
    colorMoreButton.classList.toggle("has-selection", !!selected);
    colorMoreButton.setAttribute("aria-label", selected ? `${selected.label}, more colors` : "more colors");
  }

  function setColorMoreOpen(open) {
    colorMorePanel.hidden = !open;
    colorMoreButton.setAttribute("aria-expanded", String(open));
    renderColorMoreButton();
  }

  colorMoreButton.addEventListener("click", () => setColorMoreOpen(colorMorePanel.hidden));
  const colorInput = document.querySelector("#settings-color-input");
  let pendingChip = null;

  function pendingColor() {
    if (pendingChip) return pendingChip;
    const typed = colorInput.value.trim().toLowerCase();
    return typed || null;
  }

  function buildDemoMessage(color, badgeKind, { name = username, avatar = myAvatar, ring = myAvatarRing, text = "mraow mrrp meow" } = {}) {
    const li = document.createElement("li");
    li.className = "msg";
    const avatarCol = document.createElement("div");
    avatarCol.className = "msg-avatar";
    if (avatar) {
      const av = document.createElement("img");
      av.src = avatar;
      av.className = "avatar";
      av.alt = "";
      avatarCol.appendChild(av);
    } else {
      const placeholder = document.createElement("div");
      placeholder.className = "avatar-placeholder";
      placeholder.textContent = (name || "?")[0];
      placeholder.style.backgroundColor = `hsl(${nameHash(name) % 360}, 55%, 38%)`;
      avatarCol.appendChild(placeholder);
    }
    window.applyAvatarRing(avatarCol.firstChild, ring);
    const body = document.createElement("div");
    body.className = "msg-body";
    const header = document.createElement("div");
    header.className = "msg-header";
    const namespan = document.createElement("span");
    namespan.className = "msg-username";
    const nametext = document.createElement("span");
    applyFlagColor(nametext, color);
    nametext.textContent = name;
    namespan.appendChild(nametext);
    const badge = makeVerificationBadge(badgeKind, 14);
    if (badge) namespan.appendChild(badge);
    const time = document.createElement("span");
    time.className = "msg-time";
    time.textContent = formatMessageTime(Date.now());
    header.append(namespan, time);
    const content = document.createElement("div");
    content.className = "msg-content";
    content.textContent = text;
    body.append(header, content);
    li.append(avatarCol, body);
    return li;
  }

  function renderMessagePreview() {
    const preview = document.querySelector("#settings-message-preview");
    if (preview.closest("[hidden]")) return;
    const cat = (text) => buildDemoMessage(nameColorFor(null, "emma", null), null, { name: "emma", avatar: null, ring: null, text });
    let second = cat("mraow mrrp");
    if (displayPrefs.density !== "separate") {
      const content = second.querySelector(".msg-content");
      second = document.createElement("li");
      second.className = "msg-cont";
      second.appendChild(content);
    }
    preview.replaceChildren(cat("mraow mrrp mraowwrw"), second, buildDemoMessage(nameColorFor(myColor, username, handle), myShownBadge()));
  }

  function renderColorPreview() {
    document.querySelector("#settings-color-preview").replaceChildren(
      buildDemoMessage(nameColorFor(pendingColor(), username, handle), myShownBadge()));
    const typed = !pendingChip && colorInput.value.trim();
    renderColorMoreButton();
    for (const chip of document.querySelectorAll("#settings-color-options .settings-chip[role='radio'], #settings-color-more .settings-chip")) {
      const value = chip.dataset.value || null;
      const selected = !typed && (pendingChip || null) === value;
      chip.classList.toggle("active", selected);
      chip.setAttribute("aria-checked", String(selected));
    }
    colorInput.hidden = !!pendingChip;
    updateAccountDirty();
    renderProfilePreview();
  }

  function renderColorSettings() {
    pendingChip = isNamedColor(myColor) ? myColor : null;
    colorInput.value = myColor && !isNamedColor(myColor) ? myColor : "";
    const options = document.querySelector("#settings-color-options");
    options.replaceChildren(
      colorChip(null, "default"),
      ...(myRedVerified || ["admin", "owner"].includes(role) ? [colorChip(RED_VERIFIED_COLOR, "red")] : []),
      ...nameColors.filter((color) => color.group === "main").map((color) => colorChip(color.value, color.label)),
      colorMoreButton,
    );
    colorMorePanel.replaceChildren(...extraColorGroups.flatMap(([group, title]) => {
      const heading = document.createElement("span");
      heading.className = "settings-field-label";
      heading.textContent = title;
      const list = document.createElement("div");
      list.className = "settings-chip-list";
      list.setAttribute("role", "radiogroup");
      list.setAttribute("aria-label", title);
      list.append(...nameColors.filter((color) => color.group === group).map((color) => colorChip(color.value, color.label)));
      return [heading, list];
    }));
    setColorMoreOpen(false);
    renderColorPreview();
  }

  colorInput.addEventListener("input", renderColorPreview);
  socket.on("colorChanged", (color) => {
    myColor = color || null;
    updateProfileBtn();
    renderColorSettings();
    renderBadgePreview();
  });

  const badgeOptions = [
    { value: "none", label: "default", how: "no badge next to your name." },
    { value: "verified", label: "verified", how: "given to mods and other cool people" },
    { value: "red", label: "red verified", how: "given to my wife and like 2 other people you can't get it" },
    { value: "owner", label: "owner", how: "only the owner of chat™ has this badge. you can get it if you self host it." },
  ];
  const badgeDemo = document.querySelector("#settings-badge-demo");
  const badgeHow = document.querySelector("#settings-badge-how");
  let pendingBadge = "none";

  function unlockedBadges() {
    const all = ["admin", "owner"].includes(role);
    const unlocked = { owner: all || role === "owner", red: all || myRedVerified, verified: all || myVerified };
    unlocked.none = unlocked.owner || unlocked.red || unlocked.verified;
    return unlocked;
  }

  function badgeChip(option) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.setAttribute("role", "radio");
    chip.className = "settings-chip";
    chip.dataset.value = option.value;
    if (option.value === "none") {
      const icon = document.createElement("i");
      icon.className = "ti ti-circle-off";
      icon.setAttribute("aria-hidden", "true");
      chip.appendChild(icon);
    } else {
      const img = document.createElement("img");
      img.src = BADGE_IMAGES[option.value];
      img.alt = "";
      img.className = "settings-chip-badge";
      chip.appendChild(img);
    }
    chip.appendChild(document.createTextNode(option.label));
    if (option.value !== "none" && !unlockedBadges()[option.value]) {
      const lock = document.createElement("i");
      lock.className = "ti ti-lock settings-chip-lock";
      lock.setAttribute("aria-label", "locked");
      chip.appendChild(lock);
    }
    chip.addEventListener("click", () => {
      pendingBadge = option.value;
      renderBadgePreview();
    });
    return chip;
  }

  function renderBadgePreview() {
    badgeDemo.replaceChildren(buildDemoMessage(nameColorFor(myColor, username, handle), pendingBadge));

    const option = badgeOptions.find((o) => o.value === pendingBadge);
    badgeHow.textContent = option.how;
    for (const chip of document.querySelectorAll("#settings-badge-options .settings-chip")) {
      const selected = chip.dataset.value === pendingBadge;
      chip.classList.toggle("active", selected);
      chip.setAttribute("aria-checked", String(selected));
    }
    updateAccountDirty();
    renderProfilePreview();
  }

  function previewBadgeKind() {
    if (pendingBadge === "none") return null;
    return unlockedBadges()[pendingBadge] ? pendingBadge : myShownBadge();
  }

  function previewProfileData() {
    const kind = previewBadgeKind();
    return {
      username: accountFields.username.value.trim() || username,
      pronouns: accountFields.pronouns.value.trim(),
      bio: accountFields.bio.value.trim(),
      color: pendingColor(),
      avatar: pendingAvatar === undefined ? myAvatar : pendingAvatar ? pendingAvatarUrl : null,
      status: myStatus === "invisible" ? "offline" : myStatus || "online",
      online: true,
      isOwner: kind === "owner",
      redVerified: kind === "red",
      verified: kind === "verified",
      banner: myBanner ? { url: myBanner.url, focusX: pendingFocus.x, focusY: pendingFocus.y } : null,
      theme: pendingTheme,
      avatarRing: ringPicker.value,
      customStatus: myCustomStatus,
    };
  }

  function renderStyleSummary(id, label, background) {
    const current = document.querySelector(`#settings-${id}-current`);
    current.replaceChildren(label);
    if (!background) return;
    const swatch = document.createElement("span");
    swatch.className = "settings-chip-swatch";
    swatch.style.background = background;
    current.prepend(swatch);
  }

  function renderStyleSummaries() {
    const styleLabel = (value) => nameColors.find((color) => color.value === value)?.label || "custom";
    const color = pendingColor();
    const colorLabel = !color ? "default" : color === RED_VERIFIED_COLOR ? "red" : isNamedColor(color) ? styleLabel(color) : color;
    renderStyleSummary("color", colorLabel, flags[color] || nameColorFor(color, username, handle));
    for (const [id, value] of [["ring", ringPicker.value], ["nameplate", nameplatePicker.value]]) {
      renderStyleSummary(id, value ? styleLabel(value) : "none", window.nameplateBackground(value));
    }
    renderStyleSummary("banner", myBanner ? "image" : "none");
    renderStyleSummary("theme", pendingTheme ? styleLabel(pendingTheme.preset) : "none", themeBackground(pendingTheme, nameColors));
  }

  function renderProfilePreview() {
    if (!accountFormLoaded) return;
    renderNameplatePreview();
    renderStyleSummaries();
    renderProfile(profilePreview, previewProfileData(), "preview", {
      isSelf: true,
      presets: nameColors,
      decorateName: (el, profile) => applyFlagColor(el, nameColorFor(profile.color, profile.username, profile.handle)),
      renderBadges: profileBadge,
      renderEmoji: makeReactionEmoji,
    });
  }

  function renderBadgeSettings() {
    pendingBadge = myShownBadge() ?? "none";
    document.querySelector("#settings-badge-options").replaceChildren(...badgeOptions.map(badgeChip));
    renderBadgePreview();
  }

  socket.on("badgeDisplayChanged", (display) => {
    myBadgeDisplay = display ?? null;
    updateProfileBtn();
    renderColorPreview();
    renderBadgeSettings();
  });

  const myBadgesList = document.querySelector("#settings-my-badges");
  const myBadgesEmpty = document.querySelector("#settings-my-badges-empty");
  const badgeCatalogList = document.querySelector("#settings-badge-catalog");
  const badgeCatalogHint = document.querySelector("#settings-badge-catalog-hint");
  let myBadgeState = null;
  let badgeRequestPending = false;
  let draggedBadgeId = null;

  function badgePill(badge, tag = "span") {
    const pill = document.createElement(tag);
    pill.className = "profile-badge profile-custom-badge settings-badge-pill";
    if (badge.color) pill.dataset.badgeColor = badge.color;
    if (badge.emoji) {
      const icon = document.createElement("span");
      icon.className = "profile-custom-badge-emoji";
      icon.appendChild(makeReactionEmoji(badge.emoji));
      pill.appendChild(icon);
    }
    const label = document.createElement("span");
    label.className = "profile-badge-label";
    label.textContent = badge.label;
    pill.appendChild(label);
    return pill;
  }

  function badgeIconButton(iconName, label, onClick, className = "") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `settings-badge-action ${className}`.trim();
    btn.title = label;
    btn.setAttribute("aria-label", label);
    const icon = document.createElement("i");
    icon.className = `ti ti-${iconName}`;
    icon.setAttribute("aria-hidden", "true");
    btn.appendChild(icon);
    btn.addEventListener("click", onClick);
    return btn;
  }

  async function sendBadgeRequest(event, payload, ...focusIds) {
    if (badgeRequestPending) return;
    badgeRequestPending = true;
    try {
      myBadgeState = await accountRequest(event, payload);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      badgeRequestPending = false;
      renderMyBadges();
      focusIds.map((id) => document.getElementById(id)).find((node) => node && !node.disabled)?.focus();
    }
  }

  function moveBadge(id, offset) {
    const ids = myBadgeState.badges.map((badge) => badge.id);
    const from = ids.indexOf(id);
    const to = from + offset;
    if (from === -1 || to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    const [first, second] = offset < 0 ? ["up", "down"] : ["down", "up"];
    sendBadgeRequest("setMyBadgeOrder", { ids }, `settings-badge-${first}-${id}`, `settings-badge-${second}-${id}`);
  }

  function dropBadge(targetId, after) {
    const ids = myBadgeState.badges.map((badge) => badge.id).filter((id) => id !== draggedBadgeId);
    const index = ids.indexOf(targetId);
    if (index === -1 || draggedBadgeId === null) return;
    ids.splice(after ? index + 1 : index, 0, draggedBadgeId);
    if (ids.every((id, i) => id === myBadgeState.badges[i].id)) return;
    sendBadgeRequest("setMyBadgeOrder", { ids });
  }

  function renderMyBadges() {
    if (!myBadgeState) {
      myBadgesList.replaceChildren();
      myBadgesEmpty.hidden = true;
      badgeCatalogList.replaceChildren();
      badgeCatalogHint.textContent = "loading badges…";
      return;
    }
    const { badges, catalog, pickLimit } = myBadgeState;
    const last = badges.length - 1;
    myBadgesList.replaceChildren(...badges.map((badge, index) => {
      const item = document.createElement("li");
      item.className = "settings-my-badge";
      item.classList.toggle("is-hidden", badge.hidden);
      item.draggable = badges.length > 1;
      item.dataset.badgeId = badge.id;
      const handle = document.createElement("i");
      handle.className = "ti ti-grip-vertical settings-badge-handle";
      handle.setAttribute("aria-hidden", "true");
      const info = document.createElement("span");
      info.className = "settings-my-badge-info";
      const source = document.createElement("span");
      source.className = "settings-my-badge-source";
      source.textContent = [badge.source === "self" ? "picked by you" : "from staff", badge.hidden ? "hidden" : ""].filter(Boolean).join(" · ");
      info.append(badgePill(badge), source);
      const actions = document.createElement("span");
      actions.className = "settings-my-badge-actions";
      const up = badgeIconButton("chevron-up", `move ${badge.label} up`, () => moveBadge(badge.id, -1));
      up.id = `settings-badge-up-${badge.id}`;
      up.disabled = index === 0 || badgeRequestPending;
      const down = badgeIconButton("chevron-down", `move ${badge.label} down`, () => moveBadge(badge.id, 1));
      down.id = `settings-badge-down-${badge.id}`;
      down.disabled = index === last || badgeRequestPending;
      const visibility = badgeIconButton(badge.hidden ? "eye-off" : "eye", badge.hidden ? `show ${badge.label}` : `hide ${badge.label}`,
        () => sendBadgeRequest("setMyBadgeHidden", { id: badge.id, hidden: !badge.hidden }, `settings-badge-visibility-${badge.id}`));
      visibility.id = `settings-badge-visibility-${badge.id}`;
      visibility.setAttribute("aria-pressed", String(badge.hidden));
      visibility.disabled = badgeRequestPending;
      actions.append(up, down, visibility);
      if (badge.source === "self") {
        const remove = badgeIconButton("x", `remove ${badge.label}`, () => sendBadgeRequest("removeMyBadge", { id: badge.id }), "settings-badge-remove");
        remove.disabled = badgeRequestPending;
        actions.appendChild(remove);
      }
      item.append(handle, info, actions);
      item.addEventListener("dragstart", (event) => {
        draggedBadgeId = badge.id;
        item.classList.add("dragging");
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(badge.id));
      });
      item.addEventListener("dragend", () => {
        draggedBadgeId = null;
        for (const node of myBadgesList.children) node.classList.remove("dragging", "drop-before", "drop-after");
      });
      item.addEventListener("dragover", (event) => {
        if (draggedBadgeId === null || draggedBadgeId === badge.id) return;
        event.preventDefault();
        const box = item.getBoundingClientRect();
        const after = event.clientY > box.top + box.height / 2;
        item.classList.toggle("drop-after", after);
        item.classList.toggle("drop-before", !after);
      });
      item.addEventListener("dragleave", () => item.classList.remove("drop-before", "drop-after"));
      item.addEventListener("drop", (event) => {
        event.preventDefault();
        const after = item.classList.contains("drop-after");
        item.classList.remove("drop-before", "drop-after");
        dropBadge(badge.id, after);
      });
      return item;
    }));
    myBadgesEmpty.hidden = badges.length > 0;
    const picked = new Set(badges.map((badge) => badge.catalogId).filter((id) => id != null));
    const pickedCount = picked.size;
    const available = catalog.filter((entry) => !picked.has(entry.id));
    const full = pickedCount >= pickLimit;
    badgeCatalogList.replaceChildren(...available.map((entry) => {
      const chip = badgePill(entry, "button");
      chip.type = "button";
      chip.classList.add("settings-badge-catalog-chip");
      chip.id = `settings-badge-pick-${entry.id}`;
      chip.disabled = full || badgeRequestPending;
      chip.setAttribute("aria-label", `add the ${entry.label} badge`);
      const plus = document.createElement("i");
      plus.className = "ti ti-plus";
      plus.setAttribute("aria-hidden", "true");
      chip.prepend(plus);
      chip.addEventListener("click", () => sendBadgeRequest("pickBadge", { catalogId: entry.id }));
      return chip;
    }));
    badgeCatalogHint.textContent = !catalog.length ? "there are no badges to pick yet."
      : full ? `you've picked the maximum of ${pickLimit}. remove one to pick another.`
      : !available.length ? "you've picked every badge available."
      : `you've picked ${pickedCount} of ${pickLimit}.`;
  }

  async function loadMyBadges() {
    try {
      myBadgeState = await accountRequest("getMyBadges");
    } catch (error) {
      badgeCatalogHint.textContent = error.message;
      return;
    }
    renderMyBadges();
  }

  socket.on("myBadges", (state) => {
    myBadgeState = state;
    renderMyBadges();
  });
  socket.on("badgeCatalog", () => {
    if (settingsPanel.style.display !== "none" && settingsSection === "profile") loadMyBadges();
    else myBadgeState = null;
  });

  document.querySelector("#settings-signout").addEventListener("click", () => {
    window.location.href = "/signout";
  });
  document.querySelector("#settings-manage-account").addEventListener("click", () => {
    closeSettings();
    window.Clerk?.openUserProfile({ appearance: window.clerkAppearance });
  });

  function renderBlockedUsers() {
    const list = document.querySelector("#settings-blocked-list");
    if (!list) return;
    const blocked = dmConversations.filter((c) => c.blockedByMe);
    if (!blocked.length) {
      const empty = document.createElement("p");
      empty.className = "settings-empty";
      empty.textContent = "you haven't blocked anyone.";
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...blocked.map((conversation) => {
      const row = document.createElement("div");
      row.className = "settings-blocked-row";
      const name = document.createElement("span");
      name.className = "settings-blocked-name";
      name.textContent = conversation.peer.username;
      const unblock = document.createElement("button");
      unblock.type = "button";
      unblock.textContent = "unblock";
      unblock.setAttribute("aria-label", `unblock ${conversation.peer.username}`);
      unblock.addEventListener("click", async () => {
        unblock.disabled = true;
        try {
          await dmRequest("dmBlock", { conversationId: conversation.id, blocked: false });
          showToast(`unblocked ${conversation.peer.username}`, "success");
        } catch (error) {
          showToast(error.message, "error");
          unblock.disabled = false;
        }
      });
      row.append(makeBlockedAvatar("settings-blocked-avatar"), name, unblock);
      return row;
    }));
  }

  function accountRequest(event, payload = {}) {
    return new Promise((resolve, reject) => {
      socket.timeout(15000).emit(event, payload, (error, result) => {
        if (error || !result?.success) reject(new Error(result?.error || "connection interrupted; please try again"));
        else resolve(result);
      });
    });
  }

  function relativeTime(time) {
    if (!time) return "unknown";
    const diff = Date.now() - time;
    if (diff < 60000) return "just now";
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    if (diff < 2592000000) return `${Math.floor(diff / 86400000)}d ago`;
    return new Date(time).toLocaleDateString();
  }

  const sessionsList = document.querySelector("#settings-sessions");
  const revokeOthersButton = document.querySelector("#settings-sessions-revoke-others");

  function sessionMessage(text) {
    const note = document.createElement("p");
    note.className = "settings-empty";
    note.textContent = text;
    sessionsList.replaceChildren(note);
  }

  async function loadSessions() {
    sessionMessage("loading sessions…");
    revokeOthersButton.disabled = true;
    try {
      const { sessions } = await accountRequest("listMySessions");
      if (!sessions.length) {
        sessionMessage("no active sessions found.");
        return;
      }
      revokeOthersButton.disabled = !sessions.some((session) => !session.current);
      sessionsList.replaceChildren(...sessions.map((session) => {
        const row = document.createElement("div");
        row.className = "settings-session-row";
        const icon = document.createElement("i");
        icon.className = `ti ti-${session.mobile ? "device-mobile" : "device-desktop"}`;
        icon.setAttribute("aria-hidden", "true");
        const info = document.createElement("div");
        info.className = "settings-session-info";
        const title = document.createElement("strong");
        title.textContent = session.browser || session.device || "unknown device";
        if (session.current) {
          const badge = document.createElement("span");
          badge.className = "settings-badge";
          badge.textContent = "this device";
          title.append(" ", badge);
        }
        const meta = document.createElement("span");
        meta.textContent = [session.location, session.current ? "active now" : `active ${relativeTime(session.lastActiveAt)}`]
          .filter(Boolean).join(" · ");
        info.append(title, meta);
        row.append(icon, info);
        if (!session.current) {
          const revoke = document.createElement("button");
          revoke.type = "button";
          revoke.textContent = "sign out";
          revoke.setAttribute("aria-label", `sign out ${title.textContent}`);
          revoke.addEventListener("click", async () => {
            revoke.disabled = true;
            try {
              await accountRequest("revokeMySession", { sessionId: session.id });
              showToast("signed out that device", "success");
              loadSessions();
            } catch (error) {
              showToast(error.message, "error");
              revoke.disabled = false;
            }
          });
          row.appendChild(revoke);
        }
        return row;
      }));
    } catch (error) {
      sessionMessage(error.message);
    }
  }

  document.querySelector("#settings-sessions-refresh").addEventListener("click", loadSessions);
  revokeOthersButton.addEventListener("click", async () => {
    if (!await showModal({ message: "sign out of chat™ on every other device?", confirmLabel: "sign out others" })) return;
    revokeOthersButton.disabled = true;
    try {
      const { revoked } = await accountRequest("revokeOtherSessions");
      showToast(revoked ? `signed out ${revoked} other ${revoked === 1 ? "device" : "devices"}` : "no other devices were signed in", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
    loadSessions();
  });

  const deleteForm = document.querySelector("#settings-delete-form");
  const deleteInput = document.querySelector("#settings-delete-confirm");
  const deleteSubmit = document.querySelector("#settings-delete-submit");
  const deleteError = document.querySelector("#settings-delete-error");

  function closeDeleteForm() {
    deleteForm.hidden = true;
    deleteInput.value = "";
    deleteError.hidden = true;
    deleteSubmit.disabled = true;
    document.querySelector("#settings-delete-start").hidden = false;
  }

  document.querySelector("#settings-delete-start").addEventListener("click", () => {
    document.querySelector("#settings-delete-start").hidden = true;
    document.querySelector("#settings-delete-label").textContent = `type "${username}" to confirm`;
    deleteForm.hidden = false;
    deleteInput.focus();
  });
  document.querySelector("#settings-delete-cancel").addEventListener("click", closeDeleteForm);
  deleteInput.addEventListener("input", () => {
    deleteSubmit.disabled = deleteInput.value.trim().toLowerCase() !== username.toLowerCase();
  });
  deleteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (deleteSubmit.disabled) return;
    deleteSubmit.disabled = true;
    deleteError.hidden = true;
    try {
      const response = await fetch("/me/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: deleteInput.value.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || "couldn't delete your account; try again");
      window.location.href = "/signout";
    } catch (error) {
      deleteError.textContent = error.message;
      deleteError.hidden = false;
      deleteSubmit.disabled = false;
    }
  });

  function renderAccountExtras() {
    document.querySelector("#settings-delete-area").hidden = role === "owner";
    document.querySelector("#settings-manage-account").hidden = !window.Clerk?.user;
    closeDeleteForm();
    loadSessions();
  }

  let privacySettings = { dmPrivacy: "everyone", showLastSeen: true, allowChannelInvites: true };
  const syncDmPrivacy = bindSegmented(document.querySelector("#settings-dm-privacy"), () => privacySettings.dmPrivacy,
    (value) => savePrivacy({ dmPrivacy: value }));
  const lastSeenSwitch = bindPrefSwitch("setting-last-seen", () => privacySettings.showLastSeen,
    (value) => savePrivacy({ showLastSeen: value }));
  const channelInvitesSwitch = bindPrefSwitch("setting-channel-invites", () => privacySettings.allowChannelInvites,
    (value) => savePrivacy({ allowChannelInvites: value }));

  async function savePrivacy(change) {
    const previous = privacySettings;
    privacySettings = { ...privacySettings, ...change };
    syncDmPrivacy();
    try {
      ({ settings: privacySettings } = await accountRequest("setPrivacySettings", change));
    } catch (error) {
      privacySettings = previous;
      showToast(error.message, "error");
    }
    syncDmPrivacy();
    lastSeenSwitch.checked = privacySettings.showLastSeen;
    channelInvitesSwitch.checked = privacySettings.allowChannelInvites;
  }

  async function loadPrivacySettings() {
    renderBlockedUsers();
    try {
      ({ settings: privacySettings } = await accountRequest("getPrivacySettings"));
      syncDmPrivacy();
      lastSeenSwitch.checked = privacySettings.showLastSeen;
      channelInvitesSwitch.checked = privacySettings.allowChannelInvites;
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  const mcpSwitch = document.querySelector("#setting-mcp-enabled");
  const mcpUrlInput = document.querySelector("#settings-mcp-url");
  const mcpApps = document.querySelector("#settings-mcp-apps");

  function appName(app) {
    if (app.name) return app.name;
    try {
      return new URL(app.clientId).hostname;
    } catch {
      return "unnamed app";
    }
  }

  function renderMcpSettings(state) {
    mcpSwitch.checked = state.enabled;
    mcpUrlInput.value = state.url;
    if (!state.apps.length) {
      const empty = document.createElement("p");
      empty.className = "settings-empty";
      empty.textContent = state.enabled ? "no apps have connected yet." : "turn on MCP access, then connect an app.";
      mcpApps.replaceChildren(empty);
      return;
    }
    mcpApps.replaceChildren(...state.apps.map((app) => {
      const row = document.createElement("div");
      row.className = "settings-session-row";
      const icon = document.createElement("i");
      icon.className = "ti ti-plug-connected";
      icon.setAttribute("aria-hidden", "true");
      const info = document.createElement("div");
      info.className = "settings-session-info";
      const title = document.createElement("strong");
      title.textContent = appName(app);
      if (app.revoked) {
        const badge = document.createElement("span");
        badge.className = "settings-badge";
        badge.textContent = "disconnected";
        title.append(" ", badge);
      }
      const meta = document.createElement("span");
      meta.textContent = `last used ${relativeTime(app.lastUsedAt)} · connected ${new Date(app.firstUsedAt).toLocaleDateString()}`;
      info.append(title, meta);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.textContent = app.revoked ? "allow again" : "disconnect";
      if (!app.revoked) toggle.className = "settings-danger";
      toggle.setAttribute("aria-label", `${app.revoked ? "allow" : "disconnect"} ${title.firstChild.textContent}`);
      toggle.addEventListener("click", async () => {
        toggle.disabled = true;
        try {
          renderMcpSettings(await accountRequest("setMcpAppRevoked", { clientId: app.clientId, revoked: !app.revoked }));
        } catch (error) {
          showToast(error.message, "error");
          toggle.disabled = false;
        }
      });
      row.append(icon, info, toggle);
      return row;
    }));
  }

  async function loadMcpSettings() {
    try {
      renderMcpSettings(await accountRequest("getMcpSettings"));
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  mcpSwitch.addEventListener("change", async () => {
    const enabled = mcpSwitch.checked;
    mcpSwitch.disabled = true;
    try {
      renderMcpSettings(await accountRequest("setMcpEnabled", { enabled }));
    } catch (error) {
      mcpSwitch.checked = !enabled;
      showToast(error.message, "error");
    }
    mcpSwitch.disabled = false;
  });

  document.querySelector("#settings-mcp-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(mcpUrlInput.value);
      showToast("server URL copied", "success");
    } catch {
      mcpUrlInput.select();
    }
  });

  document.querySelector("#settings-block-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.querySelector("#settings-block-input");
    const target = input.value.trim();
    if (!target) return;
    if (target.replace(/^@/, "").toLowerCase() === (handle || "")) {
      showToast("you can't block yourself", "error");
      return;
    }
    if (!await confirmBlock(target, input)) return;
    try {
      await dmRequest("dmBlockUser", { username: target });
      input.value = "";
      showToast(`blocked ${target}`, "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  const webVersion = document.querySelector("#app-version")?.textContent || "";
  if (window.DESKTOP_VERSION) {
    document.querySelector("#app-version").textContent = `desktop v${window.DESKTOP_VERSION}`;
    document.querySelector('.settings-nav-item[data-section="about"] span').textContent = "about desktop app";
    document.querySelector(".settings-about-card strong").textContent = "chat™ for desktop";
    document.querySelector("#settings-app-version").textContent = `v${window.DESKTOP_VERSION} (web ${webVersion})`;
    document.querySelector("#version-status").style.display = "none";
    const releases = document.createElement("a");
    releases.href = "https://github.com/emmameowss/chattm-desktop/releases";
    releases.target = "_blank";
    releases.className = "settings-link";
    releases.innerHTML = '<i class="ti ti-download" aria-hidden="true"></i> releases';
    document.querySelector('[data-section="about"] .settings-button-row').prepend(releases);
    let releaseChecked = false;
    settingsPanel.addEventListener("settingssection", (e) => {
      if (e.detail !== "about" || releaseChecked) return;
      releaseChecked = true;
      fetch("https://api.github.com/repos/emmameowss/chattm-desktop/releases/latest")
        .then((r) => (r.ok ? r.json() : null))
        .then((release) => {
          const latest = String(release?.tag_name || "").replace(/^v/, "");
          const parts = (version) => version.split("-")[0].split(".").map(Number);
          const [next, current] = [parts(latest), parts(window.DESKTOP_VERSION)];
          const index = next.findIndex((n, i) => n !== current[i]);
          if (!latest || index === -1 || !(next[index] > current[index])) return;
          const status = document.querySelector("#version-status");
          status.textContent = `v${latest} is available`;
          status.classList.add("outdated");
          status.style.display = "";
          releases.innerHTML = `<i class="ti ti-download" aria-hidden="true"></i> download v${latest}`;
        })
        .catch(() => {});
    });
  } else {
    document.querySelector("#settings-app-version").textContent = webVersion;
  }

  settingsPanel.addEventListener("settingssection", (e) => {
    if (e.detail === "profile") {
      if (!accountDirty()) resetAccountForm();
      renderMyBadges();
      loadMyBadges();
    }
    if (e.detail === "account") renderAccountExtras();
    if (e.detail === "appearance") renderMessagePreview();
    if (e.detail === "privacy") loadPrivacySettings();
    if (e.detail === "apps") loadMcpSettings();
    if (e.detail === "notifications") renderMutedChannels();
    if (e.detail === "chat") renderQuickReactionSettings();
    if (e.detail === "about") loadVersionStatus();
  });
  settingsPanel.addEventListener("settingsclose", () => {
    if (pendingAvatarUrl) URL.revokeObjectURL(pendingAvatarUrl);
    pendingAvatar = undefined;
    pendingAvatarUrl = null;
    accountFormLoaded = false;
    setAccountState("");
  });

  const STATUS_OPTIONS = [
    { value: "online", label: "Online", color: "online" },
    { value: "idle", label: "Idle", color: "idle" },
    { value: "dnd", label: "Do Not Disturb", color: "dnd", hint: "no notification sounds or alerts" },
    { value: "invisible", label: "Invisible", color: "offline", hint: "you'll appear offline" },
  ];

  function statusDot(value) {
    const dot = document.createElement("span");
    dot.className = `status-dot ${value || "online"}`;
    return dot;
  }

  function statusLabel(value) {
    return STATUS_OPTIONS.find((o) => o.value === value)?.label ?? "Online";
  }

  const quickStatusButton = document.querySelector("#quick-status-btn");
  const quickStatusMenu = document.querySelector("#quick-status-menu");
  const quickStatusOptions = STATUS_OPTIONS.map(option => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "status-option";
    button.dataset.value = option.value;
    button.setAttribute("role", "menuitemradio");
    button.tabIndex = -1;
    button.append(statusDot(option.value), document.createTextNode(option.label));
    button.addEventListener("click", event => {
      event.stopPropagation();
      socket.emit("setStatus", option.value);
      myStatus = option.value;
      updateQuickStatus();
      closeQuickStatus(true);
    });
    quickStatusMenu.appendChild(button);
    return button;
  });
  const quickCustomStatus = document.createElement("button");
  quickCustomStatus.type = "button";
  quickCustomStatus.className = "status-option quick-custom-status";
  quickCustomStatus.setAttribute("role", "menuitem");
  quickCustomStatus.tabIndex = -1;
  const quickCustomIcon = document.createElement("i");
  quickCustomIcon.className = "ti ti-mood-smile";
  quickCustomIcon.setAttribute("aria-hidden", "true");
  quickCustomStatus.append(quickCustomIcon, document.createTextNode("set custom status"));
  quickCustomStatus.addEventListener("click", event => {
    event.stopPropagation();
    closeQuickStatus();
    openStatusEditor(quickStatusButton);
  });
  quickStatusMenu.appendChild(quickCustomStatus);
  const quickStatusItems = () => [...quickStatusOptions, quickCustomStatus].filter(item => !item.hidden);
  function updateQuickStatus() {
    const label = statusLabel(myStatus || "online");
    const text = document.createElement("span");
    text.className = "quick-status-label";
    text.textContent = label;
    const chevron = document.createElement("i");
    chevron.className = "ti ti-chevron-down";
    chevron.setAttribute("aria-hidden", "true");
    quickStatusButton.replaceChildren(statusDot(myStatus || "online"), text, chevron);
    quickStatusButton.setAttribute("aria-label", `change status, currently ${label}`);
    quickStatusButton.title = `change status: ${label}`;
    for (const option of quickStatusOptions) {
      const selected = option.dataset.value === (myStatus || "online");
      option.classList.toggle("active", selected);
      option.setAttribute("aria-checked", String(selected));
    }
    refreshAccountSettings();
  }
  function closeQuickStatus(restoreFocus = false) {
    quickStatusMenu.hidden = true;
    quickStatusButton.setAttribute("aria-expanded", "false");
    if (restoreFocus) quickStatusButton.focus();
  }
  function openQuickStatus(index) {
    quickStatusMenu.hidden = false;
    quickStatusButton.setAttribute("aria-expanded", "true");
    quickStatusItems()[index ?? Math.max(0, STATUS_OPTIONS.findIndex(option => option.value === myStatus))].focus();
  }
  quickStatusButton.addEventListener("click", event => {
    event.stopPropagation();
    if (quickStatusMenu.hidden) openQuickStatus();
    else closeQuickStatus();
  });
  quickStatusButton.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openQuickStatus(event.key === "ArrowUp" ? quickStatusItems().length - 1 : 0);
    }
  });
  quickStatusMenu.addEventListener("keydown", event => {
    const items = quickStatusItems();
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeQuickStatus(true); }
    else if (event.key === "Tab") closeQuickStatus();
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }
  });
  document.addEventListener("click", event => {
    if (!document.querySelector("#quick-status").contains(event.target)) closeQuickStatus();
  });
  updateQuickStatus();

  function refreshAccountSettings() {
    if (settingsPanel.style.display === "none" || settingsSection !== "profile") return;
    if (!accountDirty()) resetAccountForm();
    else renderBannerControls();
    renderColorPreview();
  }

  // saved profile
  socket.on("savedProfile", (data) => {
    if (!data) return;
    myBio = data.bio ?? "";
    myStatus = data.status === "offline" ? "invisible" : data.status ?? "online";
    updateQuickStatus();
    myPronouns = data.pronouns ?? "";
    myAvatarRing = data.avatarRing ?? null;
    updateProfileBtn();
    myNameplate = data.nameplate ?? null;
    applyNameplate(document.querySelector("#username-form"), myNameplate);
    myBanner = data.bannerUrl ? { url: data.bannerUrl, focusX: data.bannerFocusX ?? 50, focusY: data.bannerFocusY ?? 50 } : null;
    myTheme = data.themePreset || data.themeTop
      ? { top: data.themeTop ?? null, bottom: data.themeBottom ?? null, preset: data.themePreset ?? null }
      : null;
    const statusExpired = data.customStatusExpires !== null && data.customStatusExpires !== undefined && data.customStatusExpires <= Date.now();
    myCustomStatus = !statusExpired && (data.customStatusEmoji || data.customStatusText)
      ? { emoji: data.customStatusEmoji || "", text: data.customStatusText || "", expiresAt: data.customStatusExpires ?? null }
      : null;
    renderCustomStatusSettings();
    if (isProfileOpenFor(username)) refreshProfileView();
    refreshAccountSettings();
  });

  const statusDialog = document.querySelector("#status-dialog");
  const statusForm = document.querySelector("#status-form");
  const statusEmojiButton = document.querySelector("#status-emoji-btn");
  const statusEmojiRemove = document.querySelector("#status-emoji-remove");
  const statusTextInput = document.querySelector("#status-text");
  const statusTextCount = document.querySelector("#status-text-count");
  const statusClearAfter = document.querySelector("#status-clear-after");
  const statusError = document.querySelector("#status-error");
  const statusSave = document.querySelector("#status-save");
  const statusClear = document.querySelector("#status-clear");
  const settingsCustomStatusCurrent = document.querySelector("#settings-custom-status-current");
  const settingsCustomStatusEdit = document.querySelector("#settings-custom-status-edit");
  const settingsCustomStatusClear = document.querySelector("#settings-custom-status-clear");
  let statusEmoji = "";
  let statusReturnFocus = null;

  function customStatusSummary(status) {
    if (!status) return "no custom status";
    const parts = [status.emoji, status.text].filter(Boolean).join(" ");
    if (!status.expiresAt) return parts;
    const when = new Date(status.expiresAt);
    const sameDay = when.toDateString() === new Date().toDateString();
    const label = sameDay
      ? when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : when.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
    return `${parts} · clears ${label}`;
  }

  function renderCustomStatusSettings() {
    settingsCustomStatusCurrent.textContent = customStatusSummary(myCustomStatus);
    settingsCustomStatusEdit.disabled = false;
    settingsCustomStatusClear.hidden = !myCustomStatus;
    renderProfilePreview();
  }

  function renderStatusEmojiButton() {
    if (statusEmoji) {
      statusEmojiButton.replaceChildren(makeReactionEmoji(statusEmoji));
      statusEmojiButton.setAttribute("aria-label", `status emoji ${statusEmoji}, change`);
    } else {
      const icon = document.createElement("i");
      icon.className = "ti ti-mood-smile";
      icon.setAttribute("aria-hidden", "true");
      statusEmojiButton.replaceChildren(icon);
      statusEmojiButton.setAttribute("aria-label", "choose status emoji");
    }
    statusEmojiRemove.hidden = !statusEmoji;
  }

  function renderStatusCount() {
    statusTextCount.textContent = `${statusTextInput.value.length}/100`;
  }

  function showStatusError(message) {
    statusError.textContent = message || "";
    statusError.hidden = !message;
  }

  function closeStatusEditor() {
    if (!reactionPicker.hidden) closeReactionPicker();
    document.body.appendChild(reactionPicker);
    if (statusDialog.open) statusDialog.close();
    const target = statusReturnFocus;
    statusReturnFocus = null;
    if (target?.isConnected) target.focus();
  }

  function openStatusEditor(returnFocus = null) {
    statusReturnFocus = returnFocus || document.activeElement;
    statusEmoji = myCustomStatus?.emoji || "";
    statusTextInput.value = myCustomStatus?.text || "";
    statusClearAfter.value = "never";
    statusClear.hidden = !myCustomStatus;
    statusSave.disabled = false;
    showStatusError("");
    renderStatusEmojiButton();
    renderStatusCount();
    statusDialog.showModal();
    statusTextInput.focus();
  }

  statusEmojiButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!reactionPicker.hidden) {
      closeReactionPicker();
      return;
    }
    statusDialog.appendChild(reactionPicker);
    openReactionPicker(statusEmojiButton, (emoji) => {
      statusEmoji = emoji;
      renderStatusEmojiButton();
      statusEmojiButton.focus();
    });
  });
  statusEmojiRemove.addEventListener("click", () => {
    statusEmoji = "";
    renderStatusEmojiButton();
    statusEmojiButton.focus();
  });
  statusTextInput.addEventListener("input", () => {
    renderStatusCount();
    showStatusError("");
  });
  statusDialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !reactionPicker.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeReactionPicker();
      statusEmojiButton.focus();
    }
  });
  statusDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeStatusEditor();
  });
  statusDialog.addEventListener("click", (event) => {
    if (event.target === statusDialog) closeStatusEditor();
  });
  document.querySelector("#status-dialog-close").addEventListener("click", closeStatusEditor);
  document.querySelector("#status-cancel").addEventListener("click", closeStatusEditor);
  statusForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = statusTextInput.value.trim();
    if (!text && !statusEmoji) {
      socket.emit("clearCustomStatus");
      closeStatusEditor();
      return;
    }
    statusSave.disabled = true;
    socket.emit("setCustomStatus", { emoji: statusEmoji, text, expiresAt: statusExpiry(statusClearAfter.value) }, (result) => {
      statusSave.disabled = false;
      if (result?.success) closeStatusEditor();
      else showStatusError(result?.error || "couldn't save your status");
    });
  });
  statusClear.addEventListener("click", () => {
    socket.emit("clearCustomStatus");
    closeStatusEditor();
  });
  settingsCustomStatusEdit.addEventListener("click", () => openStatusEditor(settingsCustomStatusEdit));
  settingsCustomStatusClear.addEventListener("click", () => {
    socket.emit("clearCustomStatus");
    settingsCustomStatusEdit.focus();
  });

  const profileCard = document.querySelector("#profile-card");
  const profileFull = document.querySelector("#profile-full");
  const profileFullBody = document.querySelector("#profile-full-body");
  const profileBackdrop = document.querySelector("#profile-backdrop");
  const PROFILE_BADGE_LABELS = { owner: "chat™ owner", red: "red verified", verified: "verified" };
  let profileView = null;

  function profileRoot() {
    if (!profileView) return null;
    return profileView.mode === "card" ? profileCard : profileFullBody;
  }

  function profileContainer() {
    if (!profileView) return null;
    return profileView.mode === "card" ? profileCard : profileFull;
  }

  function isProfileOpenFor(targetUsername) {
    return !!profileView && profileView.username.toLowerCase() === String(targetUsername ?? "").toLowerCase();
  }

  function refreshProfileView(targetUsername) {
    if (!profileView) return;
    if (targetUsername !== undefined && !isProfileOpenFor(targetUsername)) return;
    socket.emit("getProfile", profileView.username);
  }

  function profileBadge(data) {
    const kind = data.isOwner ? "owner" : data.redVerified ? "red" : data.verified ? "verified" : null;
    if (!kind) return null;
    const wrap = document.createElement("span");
    wrap.className = "profile-badge";
    wrap.appendChild(makeVerificationBadge(kind, 16));
    const label = document.createElement("span");
    label.className = "profile-badge-label";
    label.textContent = PROFILE_BADGE_LABELS[kind];
    wrap.appendChild(label);
    return wrap;
  }

  async function messageFromProfile(data) {
    try {
      const result = await dmRequest("dmOpen", { username: data.handle });
      closeProfile(false);
      await switchDm(result.conversation.id);
    } catch (error) { showToast(error.message, "error"); }
  }

  async function blockFromProfile(data) {
    const toggle = profileContainer()?.querySelector(".profile-more-toggle");
    try {
      let conversation = dmConversations.find(c => c.peer.handle && c.peer.handle === data.handle);
      const blocked = !(data.blockedByMe || conversation?.blockedByMe);
      if (blocked && !await confirmBlock(data.username, toggle)) return;
      if (!conversation) ({ conversation } = await dmRequest("dmOpen", { username: data.handle }));
      await dmRequest("dmBlock", { conversationId: conversation.id, blocked });
    } catch (error) { showToast(error.message, "error"); }
  }

  function profileHandlers(data) {
    const mode = profileView?.mode;
    const returnFocus = profileView?.returnFocus;
    return {
      self: handle,
      presets: window.NAME_COLORS,
      decorateName: (el, profile) => applyFlagColor(el, nameColorFor(profile.color, profile.username, profile.handle)),
      renderBadges: profileBadge,
      onMessage: messageFromProfile,
      onBlock: blockFromProfile,
      onReport: (profile) => {
        closeProfile(false);
        openReportForm({ targetUsername: profile.handle, targetName: profile.username });
      },
      onEdit: () => {
        closeProfile(false);
        openSettings("profile");
      },
      onSetStatus: () => {
        closeProfile(false);
        openStatusEditor(document.querySelector("#profile-btn"));
      },
      presence: myStatus || "online",
      presenceOptions: STATUS_OPTIONS,
      onSetPresence: (value) => {
        socket.emit("setStatus", value);
        myStatus = value;
        updateQuickStatus();
      },
      onLayout: positionProfileCard,
      renderEmoji: makeReactionEmoji,
      onViewFull: mode === "card" ? (profile) => openProfileFull(profile.handle || profile.username, returnFocus) : undefined,
    };
  }

  function renderProfileLoading(root, mode) {
    root.className = `profile profile-${mode} profile-loading`;
    root.style.background = "";
    const loading = document.createElement("div");
    loading.className = "profile-loading-text";
    loading.textContent = "loading…";
    root.replaceChildren(loading);
  }

  function positionProfileCard() {
    if (!profileView || profileView.mode !== "card") return;
    if (phone.matches) {
      profileCard.style.left = "";
      profileCard.style.top = "";
      return;
    }
    const margin = 8;
    const gap = 8;
    const width = profileCard.offsetWidth;
    const height = profileCard.offsetHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;
    const anchor = profileView.anchor?.isConnected ? profileView.anchor.getBoundingClientRect() : null;
    let left = (viewportWidth - width) / 2;
    let top = (viewportHeight - height) / 2;
    const panel = profileView.anchor?.isConnected ? profileView.anchor.closest("#username-form")?.getBoundingClientRect() : null;
    if (panel && panel.top > viewportHeight / 2) {
      top = panel.top - gap - height;
      left = panel.left + gap;
    } else if (anchor) {
      top = anchor.top;
      left = anchor.right + gap;
      if (left + width > viewportWidth - margin) left = anchor.left - gap - width;
      if (left < margin) {
        left = anchor.left;
        top = anchor.bottom + gap;
        if (top + height > viewportHeight - margin) top = anchor.top - gap - height;
      }
    }
    left = Math.max(margin, Math.min(left, viewportWidth - width - margin));
    top = Math.max(margin, Math.min(top, viewportHeight - height - margin));
    profileCard.style.left = `${Math.round(left)}px`;
    profileCard.style.top = `${Math.round(top)}px`;
  }

  function openProfileCard(targetUsername, anchor, at) {
    if (!targetUsername) return;
    if (profileView?.mode === "card" && anchor && profileView.anchor === anchor) {
      closeProfile();
      return;
    }
    closeProfile(false);
    moreMenu.classList.remove("open");
    profileView = { username: targetUsername, at, mode: "card", anchor: anchor || null, returnFocus: anchor || document.activeElement };
    renderProfileLoading(profileCard, "card");
    profileCard.hidden = false;
    positionProfileCard();
    profileCard.focus({ preventScroll: true });
    socket.emit("getProfile", targetUsername, at);
  }

  function openProfileFull(targetUsername, returnFocus = document.activeElement) {
    if (!targetUsername) return;
    closeProfile(false);
    profileView = { username: targetUsername, mode: "full", anchor: null, returnFocus };
    renderProfileLoading(profileFullBody, "full");
    profileFull.hidden = false;
    profileBackdrop.hidden = false;
    profileFull.focus({ preventScroll: true });
    socket.emit("getProfile", targetUsername);
  }

  function openProfile(targetUsername) {
    openProfileFull(targetUsername);
  }

  function closeProfile(restoreFocus = true) {
    if (!profileView) return;
    const target = profileView.returnFocus;
    profileView = null;
    profileCard.hidden = true;
    profileFull.hidden = true;
    profileBackdrop.hidden = true;
    profileCard.replaceChildren();
    profileFullBody.replaceChildren();
    if (restoreFocus && target?.isConnected) target.focus({ preventScroll: true });
  }

  trackSheet(profileCard, () => !profileCard.hidden, () => closeProfile(false));
  trackSheet(profileFull, () => !profileFull.hidden, () => closeProfile(false), { backdrop: false });

  socket.on("verificationChanged", data => {
    role = data.role || "user";
    myVerified = !!data.verified;
    myRedVerified = !!data.redVerified;
    isOwner = role === "owner";
    updateProfileBtn();
    renderChannelHeader();
    updateComposer();
    renderChannels();
    renderChannelSettings();
    renderColorSettings();
    renderBadgeSettings();
    updateAdminButtons();
    if (isProfileOpenFor(username)) refreshProfileView();
  });
  socket.on("profilePresenceChanged", targetUsername => refreshProfileView(targetUsername));
  socket.on("profileUpdated", targetUsername => refreshProfileView(targetUsername));
  socket.on("profileData", (data) => {
    if (!profileView) return;
    if (data && profileView.at === undefined && !isProfileOpenFor(data.handle ?? data.username)) return;
    if (profileView.at !== undefined) {
      if (data?.handle) profileView.username = data.handle;
      profileView.at = undefined;
    }
    const payload = data || { username: profileView.username, unavailable: true };
    const isOwnProfile = !!handle && payload.handle === handle;
    if (isOwnProfile && !payload.unavailable && !payload.blockedByMe) {
      myVerified = payload.verified;
      myRedVerified = payload.redVerified ?? false;
      role = payload.role ?? "user";
      updateProfileBtn();
    }
    const container = profileContainer();
    const root = profileRoot();
    const hadFocus = container.contains(document.activeElement);
    renderProfile(root, payload, profileView.mode, profileHandlers(payload));
    if (profileView.mode === "full") {
      const fields = root.querySelector(".profile-fields");
      if (fields) fields.id = "profile-fields";
    }
    positionProfileCard();
    if (hadFocus && !container.contains(document.activeElement)) container.focus({ preventScroll: true });
  });

  document.querySelector("#profile-full-close").addEventListener("click", (event) => {
    event.stopPropagation();
    closeProfile();
  });

  window.addEventListener("resize", positionProfileCard);

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !profileView) return;
    if (document.querySelector("dialog[open]") || document.querySelector("#modal-overlay")?.style.display === "flex") return;
    const openMenu = profileContainer().querySelector(".profile-more[open], .profile-presence-picker[open]");
    event.preventDefault();
    if (openMenu) {
      openMenu.open = false;
      openMenu.querySelector("summary").focus();
      return;
    }
    closeProfile();
  });

  document.addEventListener("click", (event) => {
    if (!profileView) return;
    const container = profileContainer();
    for (const menu of container.querySelectorAll(".profile-more[open], .profile-presence-picker[open]")) {
      if (!menu.contains(event.target)) menu.open = false;
    }
    if (!event.target.isConnected || container.contains(event.target)) return;
    if (event.target.closest("dialog, #modal-overlay")) return;
    if (profileView.anchor?.contains(event.target)) return;
    closeProfile(false);
  });

  // custom emoji picker
  const emojiPicker = document.querySelector("#emoji-picker");
  const emojiBtn = document.querySelector("#emoji-btn");

  const emojiSearch = document.createElement("input");
  emojiSearch.type = "text";
  emojiSearch.autocomplete = "off";
  emojiSearch.className = "emoji-picker-search";
  emojiSearch.placeholder = "search emoji";
  emojiSearch.setAttribute("aria-label", "search custom emoji");
  const emojiSearchBar = document.createElement("div");
  emojiSearchBar.className = "emoji-picker-search-bar";
  emojiSearchBar.appendChild(emojiSearch);

  function filterEmojiPicker() {
    const query = emojiSearch.value.trim().toLowerCase().replaceAll(":", "");
    for (const btn of emojiPicker.querySelectorAll("button[data-shortcode]")) {
      btn.hidden = !!query && !btn.dataset.shortcode.includes(query);
    }
  }

  emojiSearch.addEventListener("input", filterEmojiPicker);
  emojiSearch.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      emojiPicker.style.display = "none";
      emojiBtn.focus();
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    emojiPicker.querySelector("button[data-shortcode]:not([hidden])")?.click();
  });

  function renderEmojiPicker() {
    const lazy = emojiPicker.style.display === "none";
    emojiPicker.replaceChildren(emojiSearchBar);
    const entries = Object.entries(customEmoji);
    for (const [shortcode, url] of entries) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = shortcode;
      btn.dataset.shortcode = shortcode.toLowerCase();
      const img = document.createElement("img");
      if (lazy) img.dataset.src = url;
      else img.src = url;
      btn.appendChild(img);
      btn.addEventListener("click", () => {
        const input = document.querySelector("#message-input");
        const pos = input.selectionStart;
        const val = input.value;
        const insert = shortcode + " ";
        input.value = val.slice(0, pos) + insert + val.slice(pos);
        input.selectionStart = input.selectionEnd = pos + insert.length;
        resizeComposer();
        input.focus();
        emojiPicker.style.display = "none";
      });
      emojiPicker.appendChild(btn);
    }
    filterEmojiPicker();
  }

  socket.on("emoji", (map) => {
    customEmoji = map;
    renderEmojiPicker();
  });
  socket.on("emojiUpdate", (map) => {
    customEmoji = map;
    renderEmojiPicker();
    document.querySelectorAll("img.custom-emoji").forEach(image => {
      const shortcode = image.alt;
      if (Object.hasOwn(map, shortcode)) {
        image.src = map[shortcode];
      } else {
        image.replaceWith(document.createTextNode(shortcode));
      }
    });
  });

  emojiBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = emojiPicker.style.display === "none";
    emojiPicker.style.display = opening ? "grid" : "none";
    if (opening) {
      // lazy-load images now that the picker is visible
      emojiPicker.querySelectorAll("img[data-src]").forEach((img) => {
        img.src = img.dataset.src;
        delete img.dataset.src;
      });
      emojiSearch.value = "";
      filterEmojiPicker();
      emojiPicker.scrollTop = 0;
      if (!phone.matches) emojiSearch.focus();
    }
  });

  document.addEventListener("click", (e) => {
    if (!emojiPicker.contains(e.target) && e.target !== emojiBtn) {
      emojiPicker.style.display = "none";
    }
  });

  trackSheet(emojiPicker, () => emojiPicker.style.display !== "none", () => {
    emojiPicker.style.display = "none";
  });

  // typing indicator stuff
  let typeTimeout;
  document.querySelector("#message-input").addEventListener("input", () => {
    emitTyping(true);
    clearTimeout(typeTimeout);
    typeTimeout = setTimeout(() => emitTyping(false), 2000);
    updateCharCounter()
    resizeComposer();
  });

  function resizeComposer() {
    const input = document.querySelector("#message-input");
    input.style.height = "auto";
    const base = input.offsetHeight;
    input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
    document.documentElement.style.setProperty("--composer-growth", `${Math.max(0, input.offsetHeight - base)}px`);
    if (atBottom) scrollToBottom();
  }

  phone.addEventListener("change", resizeComposer);

  const typingUsers = new Set();

  function updateTypingIndicator() {
    const ind = document.querySelector("#typing-indicator");
    if (typingUsers.size === 0) {
      ind.textContent = "";
    } else if (typingUsers.size >= 3) {
      ind.textContent = "several people are typing...";
    } else {
      const names = [...typingUsers].join(", ");
      ind.textContent = `${names} ${typingUsers.size === 1 ? "is" : "are"} typing...`;
    }
  }

  socket.on("typing", (name) => {
    if (currentDm || currentPrivate || switchingDm) return;
    typingUsers.add(name);
    updateTypingIndicator();
  });

  socket.on("stopTyping", (name) => {
    if (currentDm || currentPrivate || switchingDm) return;
    typingUsers.delete(name);
    updateTypingIndicator();
  });

  // join only appears when active function
  function activitya() {
    if (!activity) {
      activity = true;
      socket.emit("userActive");
    }
  }

  // message history
  let pendingJump = null;
  const pageUrl = new URL(window.location.href);
  let linkedMessage = pageUrl.searchParams.get("message") || sessionStorage.getItem("openMessage");
  sessionStorage.removeItem("openMessage");
  if (pageUrl.searchParams.has("message")) {
    pageUrl.searchParams.delete("message");
    window.history.replaceState({}, "", pageUrl);
  }

  socket.on("history", (messages) => {
    if (currentDm || currentPrivate || switchingDm) return;
    setOlderView(false);
    renderHistory(messages);
    socket.emit("getPins");
    const jump = pendingJump;
    pendingJump = null;
    if (jump?.view === viewRequest) finishJump(jump);
    if (linkedMessage) {
      const id = linkedMessage;
      linkedMessage = null;
      openMessage(id);
    }
  });

  const olderBar = document.querySelector("#older-bar");

  function setOlderView(active) {
    olderView = active;
    missedMessages = 0;
    renderOlderBar();
  }

  function renderOlderBar() {
    olderBar.hidden = !olderView;
    document.querySelector("#older-bar-text").textContent = missedMessages
      ? `jump to latest (${missedMessages} new)`
      : "viewing older messages, jump to latest";
  }

  function arrivedWhileOlder(mine) {
    if (mine) return showLatest();
    missedMessages++;
    renderOlderBar();
  }

  async function showLatest() {
    const view = viewRequest;
    try {
      const { messages } = currentPrivate
        ? await dmRequest("pcOpen", { channelId: currentPrivate })
        : await accountRequest("getLatestMessages");
      if (view !== viewRequest || !olderView) return;
      setOlderView(false);
      closeEditor();
      renderHistory(messages);
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  olderBar.addEventListener("click", showLatest);

  function isRendered(id) {
    return !!document.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  }

  function finishJump({ id, messages }) {
    if (isRendered(id)) {
      requestAnimationFrame(() => jumpToMessage(id));
      return;
    }
    closeEditor();
    setOlderView(true);
    renderHistory(messages);
    atBottom = false;
    jumpToMessage(id, "auto");
  }

  async function openMessage(id) {
    if (!currentDm && !switchingDm && isRendered(id)) {
      jumpToMessage(id);
      return;
    }
    const view = viewRequest;
    try {
      const { channel, privateChannelId, messages } = await accountRequest("getMessageContext", { messageId: id });
      if (view !== viewRequest) return;
      const jump = { id, messages };
      if (privateChannelId) {
        if (currentPrivate !== privateChannelId || switchingDm) await switchPrivate(privateChannelId);
        if (currentPrivate === privateChannelId && !switchingDm) finishJump(jump);
      } else if (currentDm || currentPrivate || switchingDm || currentChannel !== channel) {
        switchChannel(channel);
        pendingJump = { ...jump, view: viewRequest };
      } else finishJump(jump);
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  function linkedMessageId(link) {
    if (!link.startsWith(`${window.location.origin}/?`)) return null;
    return new URL(link).searchParams.get("message")?.match(/^[a-f0-9-]{36}/)?.[0] ?? null;
  }

  function rerenderMessages() {
    const list = document.querySelector("ul");
    const stick = atBottom;
    const offset = list.scrollHeight - list.scrollTop;
    renderPrivateHistory(renderedHistory);
    if (stick) scrollToBottom();
    else {
      atBottom = false;
      list.scrollTop = list.scrollHeight - offset;
    }
  }

  function alertKeyword(message, key, place, visible) {
    if (!keywordRegex || !message.text || message.system || message.mine || message.authorBlocked) return;
    if (isMe(message.handle) || mutedChannels.has(key) || !alertsAllowed()) return;
    const word = plainText(message.text, " ").match(keywordRegex)?.[0];
    if (!word) return;
    const title = `${message.username} said "${word}" in ${place}`;
    if (notificationPrefs.soundMentions) beep();
    notifyBackground(title, message.poll ? `📊 ${message.text}` : message.text, () => openMessage(message.id));
    if (!visible && !document.hidden) showToast(title, "info", () => openMessage(message.id));
  }

  socket.on("keywordMessage", (message) => alertKeyword(message, message.channel, `#${message.channel}`, false));

  const keywordInput = document.querySelector("#settings-keyword-input");
  let keywordTimer;

  function saveKeywords() {
    clearTimeout(keywordTimer);
    const next = keywordInput.value.split(",").map((word) => word.replace(/\s+/g, " ").trim()).filter((word) => word.length > 1);
    if (JSON.stringify(next) === JSON.stringify(keywords)) return;
    accountRequest("setKeywords", { keywords: next }).catch((error) => showToast(error.message, "error"));
  }

  keywordInput.addEventListener("input", () => {
    clearTimeout(keywordTimer);
    keywordTimer = setTimeout(saveKeywords, 800);
  });
  keywordInput.addEventListener("change", saveKeywords);

  socket.on("preferences", receivePreferences);

  const sectionPreferences = {
    appearance: ["theme", "accent", "textSize", "density", "clock24", "tooltipsHidden"],
    chat: ["showReactions", "showCharCounter", "quickReactions", "dataSaver"],
    notifications: ["soundMentions", "soundDms", "notificationSound", "notificationVolume", "tabUnread", "browserNotifications", "quietHours"],
    accessibility: ["reduceMotion", "highContrast"],
  };
  const resetNotes = {
    appearance: " your saved custom backgrounds are kept.",
    notifications: " your keywords and muted channels are kept.",
  };
  for (const button of document.querySelectorAll("[data-reset]")) {
    button.addEventListener("click", async () => {
      const section = button.dataset.reset;
      const confirmed = await showModal({
        message: `put ${section} settings back to their defaults?${resetNotes[section] || ""}`,
        confirmLabel: "reset",
      });
      button.focus();
      if (!confirmed) return;
      for (const key of sectionPreferences[section]) savePreference(key, null);
      refreshPreferences();
      if (section === "appearance") {
        if (backgroundEditor) closeBackgroundEditor();
        if (backgroundState.background) selectBackground(null);
        if (backgroundState.strength !== 70) {
          backgroundStrengthInput.value = 70;
          backgroundStrengthInput.dispatchEvent(new Event("change"));
        }
      }
      showToast(`${section} settings reset`, "success");
    });
  }

  socket.on("keywords", (list) => {
    const changed = JSON.stringify(list) !== JSON.stringify(keywords);
    keywords = list;
    keywordRegex = keywordPattern(keywords);
    if (document.activeElement !== keywordInput) keywordInput.value = keywords.join(", ");
    if (changed && renderedHistory.length) rerenderMessages();
  });

  function highlightKeywords(root) {
    if (!keywordRegex) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      if (node.parentElement.closest("a, .mention")) continue;
      const text = node.data;
      const parts = [];
      let index = 0;
      for (const match of text.matchAll(keywordRegex)) {
        const mark = document.createElement("mark");
        mark.className = "keyword";
        mark.textContent = match[0];
        parts.push(text.slice(index, match.index), mark);
        index = match.index + match[0].length;
      }
      if (parts.length) node.replaceWith(...parts, text.slice(index));
    }
  }

  socket.on("authorProfileChanged", (profile) => {
    const matches = (h) => !!h && (h === profile.handle || h === profile.previousHandle);
    const look = {
      handle: profile.handle,
      username: profile.username,
      avatar: profile.avatar,
      avatarRing: profile.avatarRing,
      color: profile.color,
      isToken: profile.isToken,
      verified: profile.verified,
      redVerified: profile.redVerified,
    };
    let changed = false;
    for (const message of renderedHistory) {
      if (!message.system && !message.authorBlocked && matches(message.handle)) {
        Object.assign(message, look);
        if (message.profileUsername) message.profileUsername = profile.handle;
        changed = true;
      }
      const reply = message.replyTo;
      if (reply && !reply.deleted && !reply.hidden && !reply.authorBlocked && matches(reply.handle)) {
        message.replyTo = { ...reply, ...look };
        changed = true;
      }
    }
    if (pinnedMessage && !pinnedMessage.authorBlocked && matches(pinnedMessage.handle)) {
      Object.assign(pinnedMessage, look);
      renderPinnedBar();
    }
    if (changed) rerenderMessages();
  });

  const searchInput = document.querySelector("#message-search-input");
  const searchResults = document.querySelector("#message-search-results");
  const searchList = document.querySelector("#search-results-list");
  const searchAll = document.querySelector("#search-all-channels");
  let searchTimer = null;
  let searchRequest = 0;
  let lastSearch = null;

  function formatSearchTime(time) {
    const date = new Date(time);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return formatMessageTime(time);
    return date.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    });
  }

  function highlightMatches(text, query) {
    const fragment = document.createDocumentFragment();
    const lower = text.toLowerCase();
    const needle = query.toLowerCase();
    let index = 0;
    while (needle && index < text.length) {
      const found = lower.indexOf(needle, index);
      if (found === -1) break;
      if (found > index) fragment.appendChild(document.createTextNode(text.slice(index, found)));
      const mark = document.createElement("mark");
      mark.textContent = text.slice(found, found + needle.length);
      fragment.appendChild(mark);
      index = found + needle.length;
    }
    if (index < text.length) fragment.appendChild(document.createTextNode(text.slice(index)));
    return fragment;
  }

  const searchBox = document.querySelector("#message-search");
  const searchToggle = document.querySelector("#message-search-toggle");

  function closeSearch() {
    searchResults.hidden = true;
  }

  function expandSearch() {
    searchBox.classList.add("open");
    searchToggle.setAttribute("aria-expanded", "true");
    searchInput.tabIndex = 0;
    searchInput.focus();
  }

  function collapseSearch() {
    closeSearch();
    clearTimeout(searchTimer);
    searchRequest++;
    searchInput.value = "";
    lastSearch = null;
    searchBox.classList.remove("open");
    searchToggle.setAttribute("aria-expanded", "false");
    searchInput.tabIndex = -1;
  }

  searchToggle.addEventListener("click", () => {
    if (!searchBox.classList.contains("open")) expandSearch();
    else if (!searchInput.value.trim()) {
      collapseSearch();
      searchToggle.focus();
    } else searchInput.focus();
  });

  searchInput.addEventListener("blur", () => {
    setTimeout(() => {
      if (searchInput.value.trim() || searchBox.contains(document.activeElement)) return;
      collapseSearch();
    }, 0);
  });

  function renderSearchResults({ query, results, error, scopeChannel }) {
    const title = document.querySelector("#search-results-title");
    searchResults.hidden = false;
    if (error) {
      title.textContent = error;
      searchList.replaceChildren();
      return;
    }
    const where = scopeChannel ? ` in #${scopeChannel}` : "";
    title.textContent = results.length
      ? `${results.length}${results.length === 30 ? "+" : ""} result${results.length === 1 ? "" : "s"}${where}`
      : `no results${where}`;
    searchList.replaceChildren(...results.map((message) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "search-result";
      const header = document.createElement("span");
      header.className = "search-result-header";
      const name = document.createElement("span");
      name.className = "search-result-name";
      name.textContent = message.username;
      applyFlagColor(name, nameColorFor(message.color, message.username, message.handle));
      header.appendChild(name);
      const shown = message.isToken ? "owner" : message.redVerified ? "red" : message.verified ? "verified" : null;
      const badge = makeVerificationBadge(shown, 12);
      if (badge) header.appendChild(badge);
      if (!scopeChannel) {
        const channel = document.createElement("span");
        channel.className = "search-result-channel";
        channel.textContent = `#${message.channel}`;
        header.appendChild(channel);
      }
      const time = document.createElement("span");
      time.className = "msg-time";
      time.textContent = formatSearchTime(message.time);
      time.title = new Date(message.time).toLocaleString();
      header.appendChild(time);
      const text = document.createElement("span");
      text.className = "search-result-text";
      text.appendChild(highlightMatches(plainText(message.text), query));
      item.append(header, text);
      item.addEventListener("click", () => jumpToSearchResult(message));
      return item;
    }));
  }

  function runSearch() {
    const query = searchInput.value.trim();
    clearTimeout(searchTimer);
    if (query.length < 2) {
      lastSearch = null;
      closeSearch();
      return;
    }
    const scopeChannel = searchAll.checked || currentPrivate ? null : currentChannel;
    const request = ++searchRequest;
    socket.emit("searchMessages", { query, channel: scopeChannel }, (response) => {
      if (request !== searchRequest) return;
      lastSearch = { ...response, query, scopeChannel };
      renderSearchResults(lastSearch);
    });
  }

  function jumpToSearchResult(message) {
    closeSearch();
    openMessage(message.id);
  }

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 250);
  });
  searchInput.addEventListener("focus", () => {
    if (lastSearch && searchInput.value.trim() === lastSearch.query) renderSearchResults(lastSearch);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!searchResults.hidden) closeSearch();
      else {
        collapseSearch();
        searchToggle.focus();
      }
    } else if (e.key === "ArrowDown" && !searchResults.hidden) {
      e.preventDefault();
      searchList.querySelector(".search-result")?.focus();
    }
  });
  searchList.addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp", "Escape"].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Escape") {
      closeSearch();
      searchInput.focus();
      return;
    }
    const items = [...searchList.querySelectorAll(".search-result")];
    const index = items.indexOf(document.activeElement);
    const next = e.key === "ArrowDown" ? items[index + 1] : items[index - 1];
    if (next) next.focus();
    else if (e.key === "ArrowUp") searchInput.focus();
  });
  document.querySelector("#message-search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    runSearch();
  });
  searchAll.addEventListener("change", runSearch);
  document.querySelector("#message-search").addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", closeSearch);

  const pinnedBar = document.querySelector("#pinned-bar");
  const pinnedUnpin = document.querySelector("#pinned-bar-unpin");
  let pinnedMessage = null;

  function renderPinnedBar() {
    const message = currentDm ? null : pinnedMessage;
    pinnedBar.hidden = !message;
    document.documentElement.classList.toggle("has-pin", !!message);
    if (!message) return;
    const name = document.querySelector("#pinned-bar-name");
    name.textContent = message.username;
    applyFlagColor(name, nameColorFor(message.color, message.username, message.handle));
    name.parentElement.querySelector(":scope > .badge-wrap")?.remove();
    const shown = message.isToken ? "owner" : message.redVerified ? "red" : message.verified ? "verified" : null;
    const badge = makeVerificationBadge(shown, 12);
    if (badge) name.after(badge);
    const plain = message.text ? plainText(message.text).replace(/\s+/g, " ").trim() : "sent an attachment";
    const text = message.poll ? `📊 ${plain}` : plain;
    document.querySelector("#pinned-bar-text").textContent = text;
    document.querySelector("#pinned-bar-jump").title = `${message.username}: ${text}`;
    pinnedUnpin.hidden = currentPrivate ? !canPrivate("pin") : !["mod", "admin", "owner"].includes(role);
  }

  document.querySelector("#pinned-bar-jump").addEventListener("click", () => {
    if (pinnedMessage) openMessage(pinnedMessage.id);
  });

  pinnedUnpin.addEventListener("click", () => {
    if (pinnedMessage) setPinned(pinnedMessage.id, false);
  });

  socket.on("pins", ({ channel, messages }) => {
    if (currentDm || currentPrivate || channel !== currentChannel) return;
    pinnedMessage = messages[0] ?? null;
    renderPinnedBar();
  });

  socket.on("pinsChanged", (channel) => {
    if (!currentDm && !currentPrivate && channel === currentChannel) socket.emit("getPins");
  });

  // ─── Channels ───────────────────────────────────────────────────────────────
  const channelsListEl = document.querySelector("#channels-list");
  const addChannelBtn = document.querySelector("#add-channel-btn");
  const addPrivateChannelBtn = document.querySelector("#add-private-channel-btn");

  const channelUnread = new Map();

  function markChannelUnread(name) {
    if (!name || (name === currentChannel && !currentDm && !currentPrivate)) return;
    channelUnread.set(name, (channelUnread.get(name) || 0) + 1);
    renderChannels();
  }

  socket.on("channelActivity", markChannelUnread);

  socket.on("channelSummaries", (summaries) => {
    if (!Array.isArray(summaries)) return;
    channelUnread.clear();
    for (const { name, unread } of summaries) {
      if (unread > 0 && (name !== currentChannel || currentDm || currentPrivate)) channelUnread.set(name, unread);
    }
    renderChannels();
  });

  let channelReadTimer = null;

  function markOpenChannelRead() {
    if (currentDm || currentPrivate || document.hidden || channelReadTimer) return;
    channelReadTimer = setTimeout(() => {
      channelReadTimer = null;
      if (!currentDm && !currentPrivate && !document.hidden) socket.emit("markChannelRead", { channel: currentChannel }, () => {});
    }, 5000);
  }

  document.addEventListener("visibilitychange", markOpenChannelRead);

  if (window.DESKTOP_VERSION) {
    const mac = navigator.userAgent.includes("Mac OS X");
    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]") ||
          document.querySelector("#modal-overlay")?.style.display === "flex") return;
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const name = channelList[Number(e.key) - 1];
        if (!name) return;
        e.preventDefault();
        closeDrawers();
        switchChannel(name);
      } else if (mod && !e.altKey && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        openSettings();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const items = [...document.querySelectorAll("#channels-list .channel-item, #dm-list .channel-item")];
        const current = items.findIndex((item) => item.classList.contains("active"));
        const step = e.key === "ArrowUp" ? -1 : 1;
        const target = e.shiftKey
          ? items.map((_, i) => items[(((current + step * (i + 1)) % items.length) + items.length) % items.length])
            .find((item) => item.classList.contains("unread") || item.querySelector(".dm-unread"))
          : items[current + step];
        if (!target) return;
        e.preventDefault();
        target.click();
      }
    });
  }

  function refreshDrawerUnread() {
    const channelCount = [...channelUnread.values()].reduce((total, count) => total + count, 0);
    const dmCount = dmConversations.reduce((total, c) => total + c.unread, 0);
    const privateCount = privateChannels.reduce((total, c) => total + (c.unread || 0), 0);
    setDrawerUnread(channelCount + dmCount + privateCount > 0);
  }

  let draggedChannel = null;
  let channelsRenderPending = false;

  function canReorderChannels() {
    return ["admin", "owner"].includes(role);
  }

  function reorderChannels(order) {
    if (order.every((name, index) => name === channelList[index])) return;
    channelList = order;
    renderChannels();
    renderChannelSettings();
    socket.emit("reorderChannels", { order });
  }

  function moveChannel(name, target, after) {
    if (name === target) return;
    const order = channelList.filter((channel) => channel !== name);
    const index = order.indexOf(target);
    if (index < 0) return;
    order.splice(after ? index + 1 : index, 0, name);
    reorderChannels(order);
  }

  function clearChannelDropMarkers() {
    for (const el of channelsListEl.querySelectorAll(".drop-before, .drop-after")) el.classList.remove("drop-before", "drop-after");
  }

  function attachChannelDrag(item, name) {
    item.draggable = true;
    item.addEventListener("dragstart", (e) => {
      draggedChannel = name;
      item.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", name);
    });
    item.addEventListener("dragend", () => {
      draggedChannel = null;
      item.classList.remove("dragging");
      clearChannelDropMarkers();
      if (channelsRenderPending) renderChannels();
    });
    item.addEventListener("dragover", (e) => {
      if (!draggedChannel || draggedChannel === name) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const rect = item.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      clearChannelDropMarkers();
      item.classList.add(after ? "drop-after" : "drop-before");
    });
    item.addEventListener("dragleave", (e) => {
      if (!item.contains(e.relatedTarget)) item.classList.remove("drop-before", "drop-after");
    });
    item.addEventListener("drop", (e) => {
      if (!draggedChannel) return;
      e.preventDefault();
      const after = item.classList.contains("drop-after");
      const dragged = draggedChannel;
      draggedChannel = null;
      clearChannelDropMarkers();
      moveChannel(dragged, name, after);
    });
  }

  function renderChannels() {
    refreshDrawerUnread();
    if (draggedChannel) {
      channelsRenderPending = true;
      return;
    }
    channelsRenderPending = false;
    channelsListEl.innerHTML = "";
    const reorderable = canReorderChannels() && channelList.length > 1;
    channelList.forEach((name) => {
      const item = document.createElement("div");
      const count = channelUnread.get(name) || 0;
      item.className =
        "channel-item" + (!currentDm && !currentPrivate && name === currentChannel ? " active" : "") + (count ? " unread" : "");
      const label = document.createElement("span");
      label.className = "channel-name";
      label.textContent = name;
      item.appendChild(label);
      if (count) {
        item.setAttribute("aria-label", `${name}, ${count} unread messages`);
        const badge = document.createElement("span");
        badge.className = "dm-unread";
        badge.textContent = count > 99 ? "99+" : count;
        item.appendChild(badge);
      }
      item.addEventListener("click", () => {
        closeDrawers();
        switchChannel(name);
      });
      if (reorderable) attachChannelDrag(item, name);
      if (isOwner && name !== "main") {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "channel-delete";
        del.textContent = "×";
        del.title = "delete channel";
        del.addEventListener("click", async (e) => {
          e.stopPropagation();
          const ok = await showModal({
            message: `delete #${name}? all its messages will be removed.`,
          });
          if (ok) socket.emit("deleteChannel", name);
        });
        item.appendChild(del);
      }
      channelsListEl.appendChild(item);
    });
    for (const channel of sortedPrivateChannels()) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "channel-item channel-item-private" + (channel.id === currentPrivate ? " active" : "");
      item.setAttribute("aria-label", `private channel ${channel.name}${channel.unread ? `, ${channel.unread} unread messages` : ""}`);
      const lock = document.createElement("i");
      lock.className = "ti ti-lock channel-lock";
      lock.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "channel-name";
      label.textContent = channel.name;
      item.append(lock, label);
      if (channel.unread > 0) {
        const badge = document.createElement("span");
        badge.className = "dm-unread";
        badge.textContent = channel.unread > 99 ? "99+" : channel.unread;
        item.appendChild(badge);
      }
      item.addEventListener("click", () => {
        closeDrawers();
        switchPrivate(channel.id);
      });
      channelsListEl.appendChild(item);
    }
    if (!privateInvites.length) return;
    const header = document.createElement("div");
    header.className = "channel-invites-header";
    header.textContent = "invites";
    channelsListEl.appendChild(header);
    for (const invite of privateInvites) {
      const row = document.createElement("div");
      row.className = "channel-invite";
      row.title = `invited by ${invite.inviter}`;
      const lock = document.createElement("i");
      lock.className = "ti ti-lock channel-lock";
      lock.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "channel-name";
      label.textContent = invite.channelName;
      const join = document.createElement("button");
      join.type = "button";
      join.className = "channel-invite-btn channel-invite-join";
      join.innerHTML = '<i class="ti ti-check" aria-hidden="true"></i>';
      join.title = "join";
      join.setAttribute("aria-label", `join ${invite.channelName}, invited by ${invite.inviter}`);
      const decline = document.createElement("button");
      decline.type = "button";
      decline.className = "channel-invite-btn";
      decline.innerHTML = '<i class="ti ti-x" aria-hidden="true"></i>';
      decline.title = "decline";
      decline.setAttribute("aria-label", `decline invite to ${invite.channelName}`);
      const respond = async (accept) => {
        join.disabled = true;
        decline.disabled = true;
        try {
          await dmRequest("pcInviteRespond", { inviteId: invite.id, accept });
          if (accept) switchPrivate(invite.channelId);
        } catch (error) {
          join.disabled = false;
          decline.disabled = false;
          showToast(error.message, "error");
        }
      };
      join.addEventListener("click", () => respond(true));
      decline.addEventListener("click", () => respond(false));
      row.append(lock, label, join, decline);
      channelsListEl.appendChild(row);
    }
  }

  function switchChannel(name) {
    if (name === currentChannel && !currentDm && !currentPrivate && !switchingDm) return;
    channelUnread.delete(name);
    closePcSettings();
    viewRequest++;
    emitTyping(false);
    currentDm = null;
    currentPrivate = null;
    privateRank = null;
    switchingDm = false;
    document.documentElement.classList.remove("dm-view");
    resetConversationUi();
    renderDmList();
    renderedHistory = [];
    lastMsgMeta = null;
    showMessageSkeleton();
    socket.emit("switchChannel", name);
  }

  addChannelBtn.addEventListener("click", async () => {
    const raw = await showModal({
      message: "channel name (a-z, 0-9, - ; max 24)",
      withInput: true,
    });
    const name = (raw ?? "").trim().toLowerCase().replace(/\s+/g, "-");
    if (name) socket.emit("createChannel", name);
  });

  function loadPrivateMembers(channelId) {
    dmRequest("pcMembers", { channelId }).then((result) => {
      if (currentPrivate !== channelId) return;
      privateRank = result.rank;
      privatePermissions = result.permissions;
      privateMembers = result.members;
      privateChannelInvites = result.invites;
      renderPinnedBar();
      renderPrivateMembers();
      renderPcSettings();
    }).catch(() => {});
  }

  async function switchPrivate(id) {
    if (currentPrivate === id && !switchingDm) return;
    closePcSettings();
    const request = ++viewRequest;
    switchingDm = true;
    emitTyping(false);
    updateComposer();
    try {
      const result = await dmRequest("pcOpen", { channelId: id });
      if (request !== viewRequest) return;
      currentDm = null;
      currentPrivate = id;
      privateRank = result.rank;
      privatePermissions = {};
      privateMembers = [];
      typingSent = false;
      switchingDm = false;
      if (result.channel) {
        privateChannels = [...privateChannels.filter(c => c.id !== id), result.channel];
      }
      document.documentElement.classList.remove("dm-view");
      resetConversationUi();
      renderHistory(result.messages);
      pinnedMessage = result.pins.at(-1) ?? null;
      closeTopicEditor();
      renderChannelHeader();
      renderChannels();
      renderDmList();
      renderPrivateMembers();
      loadPrivateMembers(id);
    } catch (error) {
      if (request !== viewRequest) return;
      switchingDm = false;
      updateComposer();
      showToast(error.message, "error");
    }
  }

  function renderPrivateHistory(messages) {
    const draft = editing ? { id: editing, text: document.querySelector(".msg-edit-input")?.value } : null;
    closeEditor();
    renderHistory(messages);
    if (replyingTo && !messages.some(m => m.id === replyingTo.id)) cancelReply();
    if (draft && messages.some(m => m.id === draft.id)) openEditor(draft.id, draft.text);
  }

  addPrivateChannelBtn.addEventListener("click", async () => {
    const raw = await showModal({
      message: "private channel name (a-z, 0-9, - ; max 24)",
      withInput: true,
    });
    const name = (raw ?? "").trim().toLowerCase().replace(/\s+/g, "-");
    if (!name) return;
    try {
      const result = await dmRequest("pcCreate", { name });
      switchPrivate(result.channel.id);
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  socket.on("pcList", ({ channels, invites }) => {
    privateChannels = channels;
    privateInvites = invites;
    renderChannels();
    if (currentPrivate && channelTopicForm.hidden) renderChannelHeader();
    renderPcSettings();
    updateTabTitle();
  });

  socket.on("pcRemoved", ({ channelId }) => {
    if (channelId !== currentPrivate) return;
    const name = activePrivate()?.name || "that channel";
    switchChannel("main");
    showToast(`you're no longer in ${name}`);
  });

  socket.on("pcMembersChanged", ({ channelId }) => {
    if (channelId === currentPrivate && !switchingDm) loadPrivateMembers(channelId);
  });

  socket.on("pcHistory", ({ privateChannelId, messages, pins }) => {
    if (privateChannelId !== currentPrivate || switchingDm) return;
    setOlderView(false);
    renderPrivateHistory(messages);
    pinnedMessage = pins.at(-1) ?? null;
    renderPinnedBar();
  });

  socket.on("pcMessage", (message) => {
    const id = message.privateChannelId;
    if (id === currentPrivate && !switchingDm) {
      if (olderView) arrivedWhileOlder(message.mine);
      else if (!renderedHistory.some(m => m.id === message.id)) {
        renderedHistory.push(message);
        renderMessage(message);
      }
      if (document.hidden && !message.mine) {
        unread++;
        updateTabTitle();
      }
    } else if (!message.mine && id !== currentPrivate) {
      const channel = privateChannels.find(c => c.id === id);
      if (channel) {
        channel.unread = (channel.unread || 0) + 1;
        renderChannels();
        updateTabTitle();
      }
    }
    if (!message.mine && !message.authorBlocked && message.mentions?.some((m) => m.toLowerCase() === handle) && !mutedChannels.has(`pc:${id}`)) {
      if (notificationPrefs.soundMentions && alertsAllowed()) beep();
      const name = privateChannels.find(c => c.id === id)?.name || "a private channel";
      notifyBackground(`${message.username} mentioned you in ${name}`, message.text, () => openMessage(message.id));
    } else {
      alertKeyword(message, `pc:${id}`, privateChannels.find(c => c.id === id)?.name || "a private channel", id === currentPrivate && !olderView);
    }
  });

  socket.on("pcMessageDeleted", ({ privateChannelId, messageId }) => {
    if (privateChannelId !== currentPrivate || switchingDm) return;
    renderPrivateHistory(renderedHistory.filter(m => m.id !== messageId).map(m =>
      m.replyTo?.id === messageId ? { ...m, replyTo: { id: messageId, deleted: true } } : m));
  });

  socket.on("pcPins", ({ privateChannelId, pins }) => {
    if (privateChannelId !== currentPrivate || switchingDm) return;
    const pinnedIds = new Set(pins.map(m => m.id));
    for (const message of renderedHistory) {
      if (!!message.pinned === pinnedIds.has(message.id)) continue;
      message.pinned = pinnedIds.has(message.id);
      applyMessageUpdate(message);
    }
    pinnedMessage = pins.at(-1) ?? null;
    renderPinnedBar();
  });

  socket.on("pcTyping", ({ privateChannelId, username: name, typing }) => {
    if (privateChannelId !== currentPrivate || switchingDm) return;
    if (typing) typingUsers.add(name); else typingUsers.delete(name);
    updateTypingIndicator();
  });

  socket.on("channels", (names) => {
    channelList = names;
    renderChannels();
    renderChannelSettings();
  });

  const channelTopicEl = document.querySelector("#channel-topic");
  const channelTopicForm = document.querySelector("#channel-topic-form");
  const channelTopicInput = document.querySelector("#channel-topic-input");
  let channelTopics = {};
  let topicKey = null;
  let topicExpanded = false;

  const channelSettingsBtn = document.querySelector("#channel-settings-btn");

  const pcSettingsEl = document.querySelector("#pc-settings");
  const pcSettingsBackdrop = document.querySelector("#pc-settings-backdrop");
  const pcTabs = [...document.querySelectorAll("#pc-settings .pc-tab")];
  const pcPanels = [...document.querySelectorAll("#pc-settings .pc-panel")];
  const pcSettingsForm = document.querySelector("#pc-settings-form");
  const pcNameInput = document.querySelector("#pc-settings-name-input");
  const pcTopicInput = document.querySelector("#pc-settings-topic-input");
  const pcSaveBtn = document.querySelector("#pc-settings-save");
  const pcInviteEl = document.querySelector("#pc-invite");
  const pcInviteOpenBtn = document.querySelector("#pc-invite-open");
  const pcInviteSearch = document.querySelector("#pc-invite-search");
  const pcInviteStatus = document.querySelector("#pc-invite-status");
  const pcInviteResults = document.querySelector("#pc-invite-results");
  let pcSettingsTab = "members";
  let pcSettingsReturnFocus = null;
  let pcInviteReturnFocus = null;
  let pcInviteTimer = null;
  let pcInviteRequest = 0;
  let pcFormValues = { name: "", topic: "" };

  function isPrivateManager() { return privateRank === "creator" || privateRank === "manager"; }
  function isMe(name) { return !!handle && String(name).toLowerCase() === handle; }

  function privateSuccessor(members) {
    const others = members.filter(m => !isMe(m.handle));
    const managers = others.filter(m => m.rank === "manager")
      .sort((a, b) => (a.promotedAt ?? 0) - (b.promotedAt ?? 0) || a.joinedAt - b.joinedAt);
    if (managers.length) return managers[0].username;
    return [...others].sort((a, b) => a.joinedAt - b.joinedAt)[0]?.username ?? null;
  }

  function showPcTab(name, focus = false) {
    if (name === "permissions" && !isPrivateManager()) name = "members";
    pcSettingsTab = name;
    for (const tab of pcTabs) {
      const active = tab.dataset.tab === name;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    }
    for (const panel of pcPanels) panel.hidden = panel.dataset.tab !== name;
  }

  function fillPcForm(channel, force = false) {
    if (force || pcNameInput.value === pcFormValues.name) pcNameInput.value = channel.name;
    if (force || pcTopicInput.value === pcFormValues.topic) pcTopicInput.value = channel.topic || "";
    pcFormValues = { name: channel.name, topic: channel.topic || "" };
  }

  function pcRequest(button, event, payload) {
    button.disabled = true;
    return dmRequest(event, payload).catch((error) => {
      button.disabled = false;
      showToast(error.message, "error");
      return null;
    });
  }

  function pcRowButton(label, ariaLabel, danger = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-label", ariaLabel);
    if (danger) button.className = "settings-danger";
    return button;
  }

  function pcTag(text, muted = false) {
    const tag = document.createElement("span");
    tag.className = muted ? "pc-tag pc-tag-muted" : "pc-tag";
    tag.textContent = text;
    return tag;
  }

  function pcMemberRow(channel, member) {
    const row = document.createElement("div");
    row.className = "settings-blocked-row pc-member-row";
    const name = document.createElement("span");
    name.className = "settings-blocked-name";
    name.textContent = member.username;
    row.append(makeDmAvatar(member), name);
    if (member.rank !== "member") row.appendChild(pcTag(member.rank));
    const actions = document.createElement("div");
    actions.className = "pc-member-actions";
    if (!isMe(member.handle) && privateRank === "creator" && member.rank !== "creator") {
      const promote = member.rank !== "manager";
      const toggle = pcRowButton(promote ? "make manager" : "remove manager",
        `${promote ? "make" : "stop making"} ${member.username} a manager`);
      toggle.addEventListener("click", () => pcRequest(toggle, "pcSetManager",
        { channelId: channel.id, username: member.handle, manager: promote }));
      actions.appendChild(toggle);
    }
    if (!isMe(member.handle) && member.rank === "member" && isPrivateManager()) {
      const remove = pcRowButton("remove", `remove ${member.username}`, true);
      remove.addEventListener("click", async () => {
        const ok = await showModal({ message: `remove ${member.username} from ${channel.name}? they'll need a new invite to come back.`, confirmLabel: "remove" });
        if (ok) pcRequest(remove, "pcRemove", { channelId: channel.id, username: member.handle });
      });
      actions.appendChild(remove);
    }
    if (actions.childElementCount) row.appendChild(actions);
    return row;
  }

  function pcInviteRow(invite) {
    const row = document.createElement("div");
    row.className = "settings-blocked-row pc-member-row";
    const name = document.createElement("span");
    name.className = "settings-blocked-name";
    name.textContent = invite.username;
    row.append(makeDmAvatar({ username: invite.username }), name, pcTag(`invited by ${invite.inviter}`, true));
    if (isPrivateManager() || invite.mine) {
      const actions = document.createElement("div");
      actions.className = "pc-member-actions";
      const cancel = pcRowButton("cancel", `cancel the invite for ${invite.username}`, true);
      cancel.addEventListener("click", () => pcRequest(cancel, "pcInviteCancel", { inviteId: invite.id }));
      actions.appendChild(cancel);
      row.appendChild(actions);
    }
    return row;
  }

  function renderPcSettings() {
    if (!pcSettingsChannel) return;
    const channel = activePrivate();
    if (!channel || channel.id !== pcSettingsChannel) {
      closePcSettings();
      return;
    }
    const manager = isPrivateManager();
    const count = privateMembers.length;
    document.querySelector("#pc-settings-name").textContent = channel.name;
    document.querySelector("#pc-settings-summary").textContent = count ? `private · ${count} ${count === 1 ? "member" : "members"}` : "private";
    document.querySelector("#pc-tab-permissions").hidden = !manager;
    if (pcSettingsTab === "permissions" && !manager) showPcTab("members");

    pcInviteOpenBtn.hidden = !canPrivate("invite");
    if (pcInviteOpenBtn.hidden) closePcInvite(false);
    document.querySelector("#pc-members-heading").textContent = `members · ${count}`;
    document.querySelector("#pc-members-list").replaceChildren(...privateMembers.map(member => pcMemberRow(channel, member)));
    const invitesHeading = document.querySelector("#pc-invites-heading");
    invitesHeading.textContent = `pending invites · ${privateChannelInvites.length}`;
    invitesHeading.hidden = !privateChannelInvites.length;
    document.querySelector("#pc-invites-list").replaceChildren(...privateChannelInvites.map(pcInviteRow));

    for (const sync of pcPermissionSyncs) sync();

    fillPcForm(channel);
    pcNameInput.disabled = !manager;
    pcTopicInput.disabled = !canPrivate("topic");
    pcSaveBtn.parentElement.hidden = pcNameInput.disabled && pcTopicInput.disabled;
    document.querySelector("#pc-destroy").hidden = privateRank !== "creator";
    let hint = "leaving removes you from the channel. you'll need a new invite to come back.";
    if (privateRank === "creator" && count) {
      const successor = privateSuccessor(privateMembers);
      hint = successor ? `leaving hands the channel to ${successor}. deleting removes it and all its messages for everyone.`
        : "you're the only member, so leaving deletes the channel and all its messages.";
    }
    document.querySelector("#pc-danger-hint").textContent = hint;
  }

  function openPcSettings() {
    const channel = activePrivate();
    if (!channel) return;
    pcSettingsChannel = channel.id;
    pcSettingsReturnFocus = document.activeElement;
    fillPcForm(channel, true);
    pcSettingsEl.hidden = false;
    pcSettingsBackdrop.hidden = false;
    showPcTab("members");
    renderPcSettings();
    loadPrivateMembers(channel.id);
    pcTabs.find(tab => tab.dataset.tab === pcSettingsTab).focus();
  }

  function closePcSettings() {
    if (!pcSettingsChannel) return;
    closePcInvite(false);
    pcSettingsChannel = null;
    pcSettingsEl.hidden = true;
    pcSettingsBackdrop.hidden = true;
    if (pcSettingsReturnFocus?.isConnected) pcSettingsReturnFocus.focus();
    pcSettingsReturnFocus = null;
  }

  const pcPermissionSyncs = [...document.querySelectorAll(".pc-segmented")].map((group) => {
    const key = group.dataset.permission;
    return bindSegmented(group, () => privatePermissions[key] || "managers", (value) => setPcPermission(key, value));
  });

  async function setPcPermission(key, value) {
    const channelId = pcSettingsChannel;
    if (!channelId || privatePermissions[key] === value) return;
    privatePermissions = { ...privatePermissions, [key]: value };
    try {
      await dmRequest("pcUpdate", { channelId, permissions: { [key]: value } });
    } catch (error) {
      showToast(error.message, "error");
      loadPrivateMembers(channelId);
    }
  }

  for (const tab of pcTabs) {
    tab.addEventListener("click", () => showPcTab(tab.dataset.tab));
    tab.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      const visible = pcTabs.filter(t => !t.hidden);
      const next = visible[(visible.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length];
      showPcTab(next.dataset.tab, true);
    });
  }

  channelSettingsBtn.addEventListener("click", () => {
    if (currentPrivate) openPcSettings();
    else openChannelSettings();
  });
  document.querySelector("#pc-settings-close").addEventListener("click", closePcSettings);
  pcSettingsBackdrop.addEventListener("click", closePcSettings);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !pcSettingsChannel || e.defaultPrevented) return;
    if (document.querySelector("#modal-overlay").style.display === "flex") return;
    e.preventDefault();
    if (!pcInviteEl.hidden) closePcInvite();
    else closePcSettings();
  });

  const chSettingsEl = document.querySelector("#ch-settings");
  const chSettingsBackdrop = document.querySelector("#ch-settings-backdrop");
  const chNameInput = document.querySelector("#ch-settings-name-input");
  const chTopicInput = document.querySelector("#ch-settings-topic-input");
  const chSaveBtn = document.querySelector("#ch-settings-save");
  const chMuteInput = document.querySelector("#ch-settings-mute");
  const chTabs = [...document.querySelectorAll("#ch-settings .pc-tab")];
  const chPanels = [...document.querySelectorAll("#ch-settings .pc-panel")];
  let chSettingsChannel = null;
  let chSettingsReturnFocus = null;

  function showChTab(name, focus = false) {
    for (const tab of chTabs) {
      const active = tab.dataset.tab === name;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    }
    for (const panel of chPanels) panel.hidden = panel.dataset.tab !== name;
  }

  for (const tab of chTabs) {
    tab.addEventListener("click", () => showChTab(tab.dataset.tab));
    tab.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      const next = chTabs[(chTabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1) + chTabs.length) % chTabs.length];
      showChTab(next.dataset.tab, true);
    });
  }

  function channelPosting(name = currentChannel) {
    return channelOptions[name]?.posting === "staff" ? "staff" : "everyone";
  }

  function fillChannelForm(force = false) {
    const topic = channelTopics[chSettingsChannel] || "";
    if (force || document.activeElement !== chNameInput) chNameInput.value = chSettingsChannel;
    if (force || document.activeElement !== chTopicInput) chTopicInput.value = topic;
  }

  const syncChannelPosting = bindSegmented(document.querySelector("#ch-posting"), () => channelPosting(chSettingsChannel), (value) => {
    if (!chSettingsChannel || value === channelPosting(chSettingsChannel)) return;
    socket.emit("setChannelPosting", { channel: chSettingsChannel, posting: value });
  });

  const chSlowmodeSelect = document.querySelector("#ch-slowmode");
  const chMoveUpBtn = document.querySelector("#ch-move-up");
  const chMoveDownBtn = document.querySelector("#ch-move-down");

  function shiftChannel(offset) {
    const index = channelList.indexOf(chSettingsChannel);
    const target = index + offset;
    if (!canReorderChannels() || index < 0 || target < 0 || target >= channelList.length) return;
    const order = [...channelList];
    [order[index], order[target]] = [order[target], order[index]];
    reorderChannels(order);
  }

  chMoveUpBtn.addEventListener("click", () => shiftChannel(-1));
  chMoveDownBtn.addEventListener("click", () => shiftChannel(1));
  chSlowmodeSelect.addEventListener("change", () => {
    const seconds = Number(chSlowmodeSelect.value);
    if (!chSettingsChannel || seconds === channelSlowmode(chSettingsChannel)) return;
    socket.emit("setChannelSlowmode", { channel: chSettingsChannel, seconds });
  });

  function renderChannelSettings() {
    if (!chSettingsChannel) return;
    const isMain = chSettingsChannel === "main";
    const canAdmin = ["admin", "owner"].includes(role);
    document.querySelector("#ch-settings-name").textContent = chSettingsChannel;
    document.querySelector("#ch-settings-summary").textContent =
      `public channel · ${channelPosting(chSettingsChannel) === "staff" ? "only staff can post" : "everyone can post"}`;
    chNameInput.disabled = !isOwner || isMain;
    chTopicInput.disabled = !canEditTopic();
    chSaveBtn.parentElement.hidden = chNameInput.disabled && chTopicInput.disabled;
    for (const button of document.querySelectorAll("#ch-posting button")) button.disabled = !canAdmin;
    const canMod = ["mod", "admin", "owner"].includes(role);
    chSlowmodeSelect.value = String(channelSlowmode(chSettingsChannel));
    chSlowmodeSelect.disabled = !canMod;
    syncChannelPosting();
    const position = channelList.indexOf(chSettingsChannel);
    chMoveUpBtn.disabled = !canAdmin || position <= 0;
    chMoveDownBtn.disabled = !canAdmin || position < 0 || position >= channelList.length - 1;
    chMuteInput.checked = mutedChannels.has(chSettingsChannel);
    document.querySelector("#ch-settings-hint").textContent = isMain && isOwner
      ? "#main can't be renamed or deleted."
      : (chNameInput.disabled && !isMain ? "only the owner can rename or delete channels." : "");
    document.querySelector("#ch-danger").hidden = !isOwner || isMain;
  }

  function openChannelSettings() {
    if (currentPrivate || currentDm) return;
    chSettingsChannel = currentChannel;
    chSettingsReturnFocus = document.activeElement;
    fillChannelForm(true);
    chSettingsEl.hidden = false;
    chSettingsBackdrop.hidden = false;
    renderChannelSettings();
    showChTab("settings", true);
  }

  function closeChannelSettings() {
    if (!chSettingsChannel) return;
    chSettingsChannel = null;
    chSettingsEl.hidden = true;
    chSettingsBackdrop.hidden = true;
    if (chSettingsReturnFocus?.isConnected) chSettingsReturnFocus.focus();
    chSettingsReturnFocus = null;
  }

  document.querySelector("#ch-settings-close").addEventListener("click", closeChannelSettings);
  chSettingsBackdrop.addEventListener("click", closeChannelSettings);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !chSettingsChannel || e.defaultPrevented) return;
    if (document.querySelector("#modal-overlay").style.display === "flex") return;
    e.preventDefault();
    closeChannelSettings();
  });

  chMuteInput.addEventListener("change", () => {
    if (!chSettingsChannel) return;
    if (chMuteInput.checked) mutedChannels.add(chSettingsChannel);
    else mutedChannels.delete(chSettingsChannel);
    saveMutedChannels();
  });

  document.querySelector("#ch-settings-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const channel = chSettingsChannel;
    if (!channel) return;
    const name = chNameInput.value.trim().toLowerCase().replace(/\s+/g, "-");
    const topic = chTopicInput.value.replace(/\s+/g, " ").trim();
    let changed = false;
    if (!chTopicInput.disabled && topic !== (channelTopics[channel] || "")) {
      socket.emit("setChannelTopic", { channel, topic: topic || null });
      changed = true;
    }
    if (!chNameInput.disabled && name && name !== channel) {
      socket.emit("renameChannel", { from: channel, to: name });
      changed = true;
    }
    if (changed) showToast("channel settings saved", "success");
  });

  document.querySelector("#ch-delete").addEventListener("click", async () => {
    const channel = chSettingsChannel;
    if (!channel || !isOwner || channel === "main") return;
    const ok = await showModal({ message: `delete #${channel}? all its messages will be removed.` });
    if (!ok) return;
    closeChannelSettings();
    socket.emit("deleteChannel", channel);
  });

  socket.on("channelSettings", (settings) => {
    channelOptions = settings && typeof settings === "object" ? settings : {};
    renderChannelSettings();
    if (channelTopicForm.hidden) renderChannelHeader();
    updateComposer();
    if (!currentDm && !currentPrivate) renderEmptyState();
  });

  socket.on("channelRenamed", ({ from, to }) => {
    if (currentChannel === from) currentChannel = to;
    if (chSettingsChannel === from) {
      chSettingsChannel = to;
      fillChannelForm(true);
    }
    if (channelUnread.has(from)) {
      channelUnread.set(to, channelUnread.get(from));
      channelUnread.delete(from);
    }
    if (mutedChannels.delete(from)) {
      mutedChannels.add(to);
      saveMutedChannels();
    }
    for (const message of renderedHistory) if (message.channel === from) message.channel = to;
    if (!currentDm && !currentPrivate) {
      renderChannelHeader();
      renderEmptyState();
      updateComposer();
    }
    renderChannelSettings();
  });

  pcSettingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const channel = activePrivate();
    if (!channel || channel.id !== pcSettingsChannel) return;
    const payload = { channelId: channel.id };
    const name = pcNameInput.value.trim().toLowerCase().replace(/\s+/g, "-");
    const topic = pcTopicInput.value.replace(/\s+/g, " ").trim();
    if (!pcNameInput.disabled && name !== channel.name) payload.name = name;
    if (!pcTopicInput.disabled && topic !== (channel.topic || "")) payload.topic = topic || null;
    if (Object.keys(payload).length === 1) return;
    pcSaveBtn.disabled = true;
    try {
      await dmRequest("pcUpdate", payload);
      const saved = activePrivate();
      if (saved && saved.id === pcSettingsChannel) fillPcForm(saved, true);
      showToast("channel settings saved", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
    pcSaveBtn.disabled = false;
  });

  const pcLeaveBtn = document.querySelector("#pc-leave");
  pcLeaveBtn.addEventListener("click", async () => {
    const channel = activePrivate();
    if (!channel) return;
    let message = `leave ${channel.name}? you'll need a new invite to come back.`;
    if (privateRank === "creator") {
      const fresh = await pcRequest(pcLeaveBtn, "pcMembers", { channelId: channel.id });
      if (!fresh) return;
      pcLeaveBtn.disabled = false;
      const successor = privateSuccessor(fresh.members);
      message = successor ? `leave ${channel.name}? ${successor} will become the creator.`
        : `you're the last member of ${channel.name}, so leaving deletes it and all its messages.`;
    }
    if (!(await showModal({ message, confirmLabel: "leave" }))) return;
    try {
      await dmRequest("pcLeave", { channelId: channel.id });
      closePcSettings();
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.querySelector("#pc-destroy").addEventListener("click", async () => {
    const channel = activePrivate();
    if (!channel) return;
    const ok = await showModal({ message: `delete ${channel.name}? this removes the channel and all its messages for everyone, and can't be undone.`, confirmLabel: "delete" });
    if (!ok) return;
    try {
      await dmRequest("pcDestroy", { channelId: channel.id });
      closePcSettings();
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  function openPcInvite() {
    const channel = activePrivate();
    if (!channel || !canPrivate("invite")) return;
    pcInviteReturnFocus = document.activeElement;
    document.querySelector("#pc-invite-title").textContent = `invite people to ${channel.name}`;
    pcInviteSearch.value = "";
    pcInviteResults.replaceChildren();
    pcInviteStatus.textContent = "type a username to search.";
    pcInviteEl.hidden = false;
    pcInviteSearch.focus();
  }

  function closePcInvite(restoreFocus = true) {
    if (pcInviteEl.hidden) return;
    clearTimeout(pcInviteTimer);
    pcInviteRequest++;
    pcInviteEl.hidden = true;
    if (restoreFocus && pcInviteReturnFocus?.isConnected) pcInviteReturnFocus.focus();
    pcInviteReturnFocus = null;
  }

  function pcSearchResultRow(channelId, result) {
    const row = document.createElement("div");
    row.className = "settings-blocked-row";
    const name = document.createElement("span");
    name.className = "settings-blocked-name";
    name.textContent = result.handle ? `${result.username} @${result.handle}` : result.username;
    row.append(makeDmAvatar({ username: result.username }), name);
    if (!result.available) {
      const reason = document.createElement("span");
      reason.className = "pc-invite-reason";
      reason.textContent = result.reason;
      row.appendChild(reason);
      return row;
    }
    const invite = pcRowButton("invite", `invite ${result.username}`);
    invite.addEventListener("click", async () => {
      if (!(await pcRequest(invite, "pcInvite", { channelId, username: result.handle }))) return;
      const sent = document.createElement("span");
      sent.className = "pc-invite-reason";
      sent.textContent = "invited";
      invite.replaceWith(sent);
    });
    row.appendChild(invite);
    return row;
  }

  async function searchPcInvite(query, request) {
    const channelId = pcSettingsChannel;
    try {
      const { results } = await dmRequest("pcInviteSearch", { channelId, query });
      if (request !== pcInviteRequest) return;
      pcInviteStatus.textContent = results.length ? "" : `no one found for "${query}".`;
      pcInviteResults.replaceChildren(...results.map(result => pcSearchResultRow(channelId, result)));
    } catch (error) {
      if (request !== pcInviteRequest) return;
      pcInviteResults.replaceChildren();
      pcInviteStatus.textContent = error.message;
    }
  }

  pcInviteSearch.addEventListener("input", () => {
    clearTimeout(pcInviteTimer);
    const request = ++pcInviteRequest;
    const query = pcInviteSearch.value.trim();
    if (!query) {
      pcInviteResults.replaceChildren();
      pcInviteStatus.textContent = "type a username to search.";
      return;
    }
    pcInviteStatus.textContent = "searching…";
    pcInviteTimer = setTimeout(() => searchPcInvite(query, request), 250);
  });
  pcInviteOpenBtn.addEventListener("click", openPcInvite);
  document.querySelector("#pc-invite-close").addEventListener("click", () => closePcInvite());
  pcInviteEl.addEventListener("click", (e) => {
    if (e.target === pcInviteEl) closePcInvite();
  });

  function canEditTopic() {
    return !currentPrivate && ["mod", "admin", "owner"].includes(role);
  }

  function renderChannelHeader() {
    const name = document.querySelector("#channel-header-name");
    const privateChannel = activePrivate();
    if (privateChannel) {
      const lock = document.createElement("i");
      lock.className = "ti ti-lock channel-header-lock";
      lock.setAttribute("aria-label", "private channel");
      name.replaceChildren(lock, document.createTextNode(privateChannel.name));
    } else {
      const hash = document.createElement("span");
      hash.className = "channel-header-hash";
      hash.textContent = "#";
      name.replaceChildren(hash, document.createTextNode(currentChannel));
    }
    updateDesktopTitle();
    const topic = (privateChannel ? privateChannel.topic : channelTopics[currentChannel]) || "";
    const editable = canEditTopic();
    const key = privateChannel ? `pc:${privateChannel.id}` : currentChannel;
    if (key !== topicKey) {
      topicKey = key;
      topicExpanded = false;
    }
    channelTopicEl.textContent = topic || (editable ? "add a topic" : "");
    channelTopicEl.title = topic;
    channelTopicEl.classList.toggle("empty", !topic);
    channelTopicEl.classList.toggle("editable", editable && !topic);
    channelTopicEl.hidden = !topic && !editable;
    document.querySelector("#channel-header").classList.toggle("topic-open", !!topic && topicExpanded);
    if (topic || editable) {
      channelTopicEl.setAttribute("role", "button");
      channelTopicEl.tabIndex = 0;
    } else {
      channelTopicEl.removeAttribute("role");
      channelTopicEl.removeAttribute("tabindex");
    }
    if (topic) channelTopicEl.setAttribute("aria-expanded", String(topicExpanded));
    else channelTopicEl.removeAttribute("aria-expanded");
    if (!editable) closeTopicEditor();
    renderPinnedBar();
  }

  function openTopicEditor() {
    if (!canEditTopic()) return;
    channelTopicInput.value = channelTopics[currentChannel] || "";
    channelTopicForm.hidden = false;
    channelTopicEl.hidden = true;
    channelTopicInput.focus();
    channelTopicInput.select();
  }

  function closeTopicEditor() {
    if (channelTopicForm.hidden) return;
    channelTopicForm.hidden = true;
    renderChannelHeader();
  }

  function activateTopic() {
    if (channelTopicEl.classList.contains("empty")) {
      if (canEditTopic()) openTopicEditor();
      return;
    }
    topicExpanded = !topicExpanded;
    renderChannelHeader();
  }

  channelTopicEl.addEventListener("click", activateTopic);
  channelTopicEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activateTopic();
    }
  });
  channelTopicForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const topic = channelTopicInput.value.replace(/\s+/g, " ").trim();
    if (topic !== (channelTopics[currentChannel] || "")) {
      socket.emit("setChannelTopic", { channel: currentChannel, topic: topic || null });
    }
    closeTopicEditor();
  });
  channelTopicInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeTopicEditor();
    }
  });
  channelTopicInput.addEventListener("blur", () => {
    setTimeout(closeTopicEditor, 0);
  });

  socket.on("channelTopics", (topics) => {
    channelTopics = topics && typeof topics === "object" ? topics : {};
    if (channelTopicForm.hidden) renderChannelHeader();
  });

  renderChannelHeader();

  socket.on("switchedChannel", (name) => {
    if (currentDm || currentPrivate || switchingDm) return;
    currentChannel = name;
    closeTopicEditor();
    renderChannelHeader();
    renderChannels();
    renderEmptyState();
    updateComposer();
    typingUsers.clear();
    updateTypingIndicator();
  });

  async function sendMessageNew(e) {
    e.preventDefault();
    if (sendPending || switchingDm) return;
    hideSuggestion();
    emitTyping(false);
    const textInput = document.querySelector("#message-input");
    const fileInput = document.querySelector("#file-input");
    const file = fileInput.files[0];
    const text = textInput.value;
    if (!text.trim() && !file) return;
    if (slowmodeRemaining() > 0 && !text.startsWith("/")) return;
    const destination = { conversationId: currentDm, channel: currentChannel, privateChannelId: currentPrivate };
    const replyTo = replyingTo?.id || null;
    sendPending = true;
    updateComposer();
    try {
      if (file && file.size > MAX_SIZE) throw new Error("file too big (max is 50mb)");
      let image = null;
      let outgoingText = text;
      let attachmentId = null;
      if (file) {
        showStatus("uploading...");
        const result = await uploadFile(file, destination.conversationId);
        if (destination.conversationId) attachmentId = result.attachmentId;
        else if (file.type.startsWith("image/") || file.type.startsWith("video/")) image = result.url;
        else outgoingText = `${text}${text ? " " : ""}${file.name}: ${result.url}`;
        hideStatus();
      }
      if (destination.conversationId) {
        await dmRequest("dmSend", { conversationId: destination.conversationId, text, attachmentId, replyTo });
      } else if (destination.privateChannelId) {
        if (currentDm || switchingDm || currentPrivate !== destination.privateChannelId) throw new Error("channel changed; please resend your message");
        await dmRequest("pcSend", { channelId: destination.privateChannelId, text: outgoingText, image, replyTo });
      } else {
        // A public upload must not move into a DM or a different channel.
        if (currentDm || currentPrivate || switchingDm || currentChannel !== destination.channel) throw new Error("channel changed; please resend your message");
        socket.emit("message", { username, channel: destination.channel, text: outgoingText, image, replyTo });
        if (channelSlowmode(destination.channel) && !skipsSlowmode() && !outgoingText.startsWith("/")) {
          startSlowmodeWait(destination.channel, channelSlowmode(destination.channel));
        }
      }
      if (currentDm === destination.conversationId && currentChannel === destination.channel &&
        currentPrivate === destination.privateChannelId) {
        if (textInput.value === text) textInput.value = "";
        resizeComposer();
        if (fileInput.files[0] === file) fileInput.value = "";
        updateCharCounter();
        document.querySelector("#attach-btn").style.borderColor = "";
        document.querySelector("#attach-btn").style.color = "";
        if (replyingTo?.id === replyTo) cancelReply();
      }
    } catch (error) {
      hideStatus();
      showToast(error.message || "could not send message", "error");
    } finally {
      sendPending = false;
      updateComposer();
      textInput.focus();
    }
  }

  // force enter to send message
  document.querySelector("#file-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      document.querySelector("#message-form").requestSubmit();
    }
  });
  let atBottom = true;
  let scrolling = false;
  const msgList = document.querySelector("ul");
  msgList.addEventListener(
    "scroll",
    () => {
      if (scrolling) return;
      atBottom =
        msgList.scrollTop + msgList.clientHeight >= msgList.scrollHeight - 150;
    },
    { passive: true },
  );

  function scrollToBottom() {
    atBottom = true;
    scrolling = true;
    msgList.scrollTop = msgList.scrollHeight;
    requestAnimationFrame(() => {
      scrolling = false;
    });
  }

  function appendMessage(li) {
    const ul = document.querySelector("ul");
    const shouldScroll = atBottom;
    for (const placeholder of ul.querySelectorAll(":scope > .list-empty, :scope > .msg-skeleton")) placeholder.remove();
    ul.appendChild(li);
    if (shouldScroll) scrollToBottom();

    // re-scroll after images load since they change page height
    const img = li.querySelector("img");
    if (img && !img.complete) {
      img.addEventListener(
        "load",
        () => {
          if (atBottom) scrollToBottom();
        },
        { once: true },
      );
    }

    // nuke the oldest message because why not
    let trimmed = false;
    while (ul.children.length > maxmessages) {
      ul.removeChild(ul.firstChild);
      trimmed = true;
    }
    const first = ul.firstElementChild;
    if (trimmed && first?.dataset.day && !first.classList.contains("day-divider")) {
      const message = renderedHistory.find((m) => m.id === first.dataset.id);
      if (message) ul.prepend(makeDayDivider(message.time));
    }
  }

  socket.on("connect", () => {
    localStorage.removeItem("banned");
    hideStatus();
    delete document.documentElement.dataset.desktopStatus;
  });

  async function promptForHandle(error = "", value = handle || "") {
    if (handlePromptOpen) return;
    handlePromptOpen = true;
    const next = await showUsernameSetupPanel(error, handleSetup(value));
    handlePromptOpen = false;
    socket.emit("setHandle", next);
  }

  socket.on("savedHandle", (saved) => {
    handle = saved?.handle ?? null;
    handleConfirmed = !!saved?.confirmed;
    refreshAccountSettings();
    if (handle && !handleConfirmed) promptForHandle("", handle);
  });

  socket.on("handleSaved", (saved) => showToast(`your username is now @${saved}`, "success"));

  socket.on("handleTaken", (name) => {
    if (!handleConfirmed) promptForHandle(`"${name}" isn't available, pick another`, name);
  });

  socket.on("savedUsername", (name) => {
    const nameToUse = name || username;
    hasServerUsername = !!name;
    username = nameToUse;
    socket.emit("setUsername", nameToUse);
    updateProfileBtn();
    refreshAccountSettings();
  });

  socket.on("disconnect", () => {
    showStatus("disconnected, reconnecting...", "var(--muted)");
    document.documentElement.dataset.desktopStatus = "reconnecting…";
  });

  document
    .querySelector("#message-form")
    .addEventListener("submit", sendMessageNew);

  // more activity stuff
  document.addEventListener("click", activitya);
  document.addEventListener("keydown", activitya);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) activitya();
  });
  socket.on("message", (data) => {
    if (currentDm || currentPrivate) {
      if (!isMe(data.handle) && !isSystemMessage(data)) markChannelUnread(data.channel || currentChannel);
      alertKeyword(data, data.channel || currentChannel, `#${data.channel || currentChannel}`, false);
      return;
    }
    // ignore stray messages from another channel (race during a switch)
    if (switchingDm) return;
    if (data.channel && data.channel !== currentChannel) return;
    if (isSystemMessage(data)) return;
    if (olderView) arrivedWhileOlder(isMe(data.handle));
    else {
      renderedHistory.push(data);
      renderMessage(data);
    }
    if (data.mentions?.some((m) => m.toLowerCase() === handle) && !mutedChannels.has(data.channel || currentChannel)) {
      if (notificationPrefs.soundMentions && alertsAllowed()) beep();
      notifyBackground(`${data.username} mentioned you in #${data.channel || currentChannel}`, data.text, () => openMessage(data.id));
    } else {
      alertKeyword(data, data.channel || currentChannel, `#${data.channel || currentChannel}`, !olderView);
    }
    if (document.hidden) {
      unread++;
      updateTabTitle();
    } else if (!isMe(data.handle)) {
      markOpenChannelRead();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      unread = 0;
      renderDmList();
    }
  });

  let lastMsgMeta = null; // { username, time } - for message grouping

  // ─── replies ─────────────────────────────────────────────────────────────

  let replyingTo = null;

  function findMessageById(id) {
    return renderedHistory.find((m) => m.id === id);
  }

  function startReply(id) {
    const msg = findMessageById(id);
    if (!msg || msg.system) return;
    replyingTo = msg;
    document.querySelector("#reply-bar-username").textContent = msg.username;
    document.querySelector("#reply-bar").style.display = "flex";
    document.documentElement.classList.add("replying");
    document.querySelector("#message-input").focus();
  }

  function cancelReply() {
    replyingTo = null;
    document.querySelector("#reply-bar").style.display = "none";
    document.documentElement.classList.remove("replying");
  }

  document
    .querySelector("#reply-bar-cancel")
    .addEventListener("click", cancelReply);

  let editing = null;

  function applyMessageUpdate(message) {
    const li = document.querySelector(`li[data-id="${CSS.escape(message.id)}"]`);
    if (!li) return;
    const color = nameColorFor(message.color, message.username, message.handle);
    const content = li.querySelector(".msg-content");
    if (content && !content.querySelector(":scope > .msg-poll")) {
      const oldText = content.querySelector(":scope > .msg-text");
      const newText = message.text ? buildMsgText(message, color) : null;
      if (oldText && newText) oldText.replaceWith(newText);
      else if (oldText) oldText.remove();
      else if (newText) content.prepend(newText);
    }
    const header = li.querySelector(".msg-header");
    if (header) {
      header.querySelector(".msg-edited")?.remove();
      header.querySelector(".msg-pin-icon")?.remove();
      let anchor = header.querySelector(".msg-via") || header.querySelector(".msg-time");
      if (message.editedAt) {
        const label = makeEditedLabel(message);
        anchor.after(label);
        anchor = label;
      }
      if (message.pinned) anchor.after(makePinnedLabel());
    } else if (content) {
      placeContentEditedLabel(content, message);
    }
    li.classList.toggle("msg-pinned", !!message.pinned);
  }

  function closeEditor() {
    editing = null;
    document.querySelector(".msg-edit")?.remove();
    document.querySelectorAll("li .msg-content[hidden]").forEach((content) => { content.hidden = false; });
  }

  function openEditor(id, draft) {
    const message = renderedHistory.find((m) => m.id === id);
    const li = document.querySelector(`li[data-id="${CSS.escape(id)}"]`);
    const content = li?.querySelector(".msg-content");
    if (!message || !content) { closeEditor(); return; }
    document.querySelector(".msg-edit")?.remove();
    editing = id;
    const form = document.createElement("form");
    form.className = "msg-edit";
    const input = document.createElement("textarea");
    input.className = "msg-edit-input";
    input.rows = 1;
    input.maxLength = 2000;
    input.value = draft ?? message.text ?? "";
    input.setAttribute("aria-label", "edit message");
    const hint = document.createElement("span");
    hint.className = "msg-edit-hint";
    hint.textContent = "enter to save · esc to cancel";
    form.append(input, hint);
    content.hidden = true;
    content.after(form);
    const resize = () => {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
    };
    input.addEventListener("input", resize);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeEditor();
        document.querySelector("#message-input").focus();
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = input.value;
      if (text === (message.text ?? "")) {
        closeEditor();
        return;
      }
      if (!text.trim() && !message.image) {
        showToast("message is empty", "error");
        return;
      }
      if (currentPrivate) {
        dmRequest("pcEdit", { messageId: id, text }).catch(error => showToast(error.message, "error"));
      } else socket.emit("editMessage", { messageId: id, text });
    });
    resize();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function canEditMessage(message) {
    if (message.poll) return false;
    if (currentPrivate) return !message.system && message.mine;
    return !currentDm && !message.conversationId && !message.system && !!handle &&
      message.handle === handle;
  }

  socket.on("messageUpdated", (updated) => {
    if (currentDm || currentPrivate || switchingDm || updated.channel !== currentChannel) return;
    applyEdit(updated);
  });

  socket.on("pcMessageEdited", ({ privateChannelId, messageId, text, editedAt }) => {
    if (privateChannelId !== currentPrivate || switchingDm) return;
    const image = renderedHistory.find((m) => m.id === messageId)?.image ?? null;
    applyEdit({ id: messageId, text, editedAt, image });
  });

  function applyEdit(updated) {
    const index = renderedHistory.findIndex((m) => m.id === updated.id);
    if (index === -1) return;
    const stick = atBottom;
    Object.assign(renderedHistory[index], updated);
    if (editing === updated.id) closeEditor();
    applyMessageUpdate(renderedHistory[index]);
    for (const message of renderedHistory) {
      if (message.replyTo?.id !== updated.id || message.replyTo.hidden) continue;
      message.replyTo = { ...message.replyTo, text: updated.text, image: updated.image };
      const ref = document.querySelector(`li[data-id="${CSS.escape(message.id)}"] .reply-ref`);
      const fresh = buildReplyRef(message);
      if (ref && fresh) ref.replaceWith(fresh);
    }
    if (stick) scrollToBottom();
  }

  function jumpToMessage(id, behavior = "smooth") {
    const li = document.querySelector(`li[data-id="${CSS.escape(id)}"]`);
    if (!li) return;
    li.scrollIntoView({ behavior, block: "center" });
    li.classList.add("msg-flash");
    setTimeout(() => li.classList.remove("msg-flash"), 1200);
  }

  function buildReplyRef(data) {
    const rt = data.replyTo;
    if (!rt) return null;
    const ref = document.createElement("div");
    ref.className = "reply-ref";
    const icon = document.createElement("i");
    icon.className = "ti ti-arrow-back-up";
    ref.appendChild(icon);

    if (rt.deleted) {
      ref.classList.add("reply-ref-deleted");
      const text = document.createElement("span");
      text.textContent = "original message was deleted";
      ref.appendChild(text);
    } else {
      if (rt.authorBlocked) {
        ref.appendChild(makeBlockedAvatar("reply-ref-avatar"));
      } else if (rt.avatar) {
        const av = document.createElement("img");
        av.src = rt.avatar;
        av.className = "reply-ref-avatar";
        ref.appendChild(av);
      } else {
        const placeholder = document.createElement("div");
        placeholder.className = "reply-ref-avatar reply-ref-avatar-placeholder";
        placeholder.textContent = (rt.username || "?")[0];
        placeholder.style.backgroundColor = `hsl(${nameHash(rt.username) % 360}, 55%, 38%)`;
        ref.appendChild(placeholder);
      }
      const name = document.createElement("span");
      name.className = "reply-ref-username";
      if (rt.authorBlocked) name.classList.add("blocked-name");
      else applyFlagColor(name, nameColorFor(rt.color, rt.username, rt.handle));
      name.textContent = rt.username;
      ref.appendChild(name);

      if (rt.isToken)
        ref.appendChild(
          makeBadge(
            "https://cdn.chattm.app/verified_owner.png",
            12,
            "this user is verified to be the owner of chat™",
          ),
        );
      else if (rt.redVerified) ref.appendChild(makeRedCheckBadge(12));
      else if (rt.verified)
        ref.appendChild(
          makeBadge(
            "https://cdn.chattm.app/verified.png",
            12,
            "this user has been verified",
          ),
        );

      const snippet = document.createElement("span");
      snippet.className = "reply-ref-snippet";
      const text = rt.text ? `${rt.poll ? "📊 " : ""}${plainText(rt.text).replace(/\s+/g, " ").trim()}` : "";
      snippet.textContent = rt.hidden ? "message hidden" : text
        ? text.length > 60
          ? text.slice(0, 60) + "…"
          : text
        : rt.image
          ? "[image]"
          : "";
      ref.appendChild(snippet);
    }

    ref.addEventListener("click", (e) => {
      e.stopPropagation();
      if (currentDm || rt.deleted || rt.hidden) jumpToMessage(rt.id);
      else openMessage(rt.id);
    });
    return ref;
  }

  function makeReplyButton(data) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "msg-hover-reply";
    btn.title = "reply";
    btn.innerHTML = '<i class="ti ti-arrow-back-up"></i>';
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      startReply(data.id);
    });
    return btn;
  }

  function makeEditedLabel(data) {
    const label = document.createElement("span");
    label.className = "msg-via msg-edited";
    label.textContent = "edited";
    label.title = `edited ${new Date(data.editedAt).toLocaleString()}`;
    return label;
  }

  function makePinnedLabel() {
    const label = document.createElement("span");
    label.className = "msg-pin-icon";
    label.title = "pinned";
    label.innerHTML = '<i class="ti ti-pin" aria-hidden="true"></i>';
    label.setAttribute("aria-label", "pinned");
    return label;
  }

  function makeViaLabel() {
    const label = document.createElement("span");
    label.className = "msg-via";
    label.textContent = "sent through MCP";
    label.title = "sent by an app connected to this account through MCP";
    return label;
  }

  function makeReactButton(data) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "msg-hover-reply msg-hover-react";
    btn.title = "add reaction";
    btn.setAttribute("aria-label", "add reaction");
    btn.innerHTML = '<i class="ti ti-mood-plus"></i>';
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openReactionPicker(btn, (emoji) => reactTo(data.id, emoji));
    });
    return btn;
  }

  function canReact(data) {
    return !data.system && !data.conversationId && !data.authorBlocked;
  }

  function makeReactionEmoji(emoji) {
    if (Object.hasOwn(customEmoji, emoji)) {
      const img = document.createElement("img");
      img.src = customEmoji[emoji];
      img.alt = emoji;
      img.loading = "lazy";
      img.className = "reaction-emoji-img";
      return img;
    }
    const span = document.createElement("span");
    span.className = "reaction-emoji";
    span.textContent = emoji;
    return span;
  }

  function buildReactions(data) {
    const bar = document.createElement("div");
    bar.className = "msg-reactions";
    const reactions = data.reactions || [];
    bar.hidden = reactions.length === 0;
    for (const reaction of reactions) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "reaction-chip" + (reaction.me ? " mine" : "");
      chip.setAttribute("aria-pressed", String(reaction.me));
      const names = reaction.users.join(", ") + (reaction.count > reaction.users.length ? ` and ${reaction.count - reaction.users.length} more` : "");
      chip.title = `${names} reacted with ${reaction.emoji}`;
      chip.setAttribute("aria-label", `${reaction.emoji}, ${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}${reaction.me ? ", including you" : ""}`);
      const count = document.createElement("span");
      count.className = "reaction-count";
      count.textContent = reaction.count;
      chip.append(makeReactionEmoji(reaction.emoji), count);
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        reactTo(data.id, reaction.emoji);
      });
      bar.appendChild(chip);
    }
    if (reactions.length) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "reaction-chip reaction-add";
      add.title = "add reaction";
      add.setAttribute("aria-label", "add reaction");
      add.innerHTML = '<i class="ti ti-mood-plus"></i>';
      add.addEventListener("click", (e) => {
        e.stopPropagation();
        openReactionPicker(add, (emoji) => reactTo(data.id, emoji));
      });
      bar.appendChild(add);
    }
    return bar;
  }

  const defaultQuickReactions = ["👍", "❤️", "😂", "😮", "😢", "🔥", "🎉", "👀"];

  function loadQuickReactions() {
    try {
      const saved = JSON.parse(localStorage.getItem("quickReactions"));
      if (Array.isArray(saved) && saved.length === defaultQuickReactions.length &&
        saved.every((emoji) => typeof emoji === "string" && emoji.length <= 32)) return saved;
    } catch {}
    return [...defaultQuickReactions];
  }

  let quickReactions = loadQuickReactions();
  preferenceRefreshers.push(() => {
    quickReactions = loadQuickReactions();
    renderQuickReactionSettings();
  });

  function currentQuickReactions() {
    return quickReactions.map((emoji, index) =>
      /^:[a-z0-9_]+:$/i.test(emoji) && !Object.hasOwn(customEmoji, emoji) ? defaultQuickReactions[index] : emoji);
  }

  function reactTo(messageId, emoji) {
    if (currentPrivate) {
      dmRequest("pcReact", { messageId, emoji }).catch(error => showToast(error.message, "error"));
    } else socket.emit("toggleReaction", { messageId, emoji });
  }
  function setPinned(messageId, pinned) {
    if (currentPrivate) {
      dmRequest("pcPin", { messageId, pinned }).catch(error => showToast(error.message, "error"));
    } else socket.emit("setPinned", { messageId, pinned });
  }
  const reactionPicker = document.createElement("div");
  reactionPicker.id = "reaction-picker";
  reactionPicker.setAttribute("role", "dialog");
  reactionPicker.setAttribute("aria-label", "add reaction");
  reactionPicker.hidden = true;
  document.body.appendChild(reactionPicker);
  let reactionCallback = null;

  function pickReaction(emoji) {
    const callback = reactionCallback;
    closeReactionPicker();
    if (callback) callback(emoji);
  }

  function reactionPickerButton(emoji, label) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.appendChild(makeReactionEmoji(emoji));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      pickReaction(emoji);
    });
    return btn;
  }

  function openReactionPicker(anchor, onPick, { showQuick = true } = {}) {
    reactionCallback = onPick;
    reactionPicker.replaceChildren();
    if (showQuick) {
      const quick = document.createElement("div");
      quick.className = "reaction-picker-quick";
      for (const emoji of currentQuickReactions()) quick.appendChild(reactionPickerButton(emoji, emoji));
      reactionPicker.appendChild(quick);
    }
    const entries = Object.keys(customEmoji);
    let search = null;
    if (entries.length) {
      search = document.createElement("input");
      search.type = "text";
      search.autocomplete = "off";
      search.className = "reaction-picker-search";
      search.placeholder = "search emoji";
      search.setAttribute("aria-label", "search custom emoji");
      const grid = document.createElement("div");
      grid.className = "reaction-picker-custom";
      const buttons = entries.map((shortcode) => {
        const btn = reactionPickerButton(shortcode, shortcode);
        btn.dataset.shortcode = shortcode.toLowerCase();
        grid.appendChild(btn);
        return btn;
      });
      search.addEventListener("input", () => {
        const query = search.value.trim().toLowerCase().replaceAll(":", "");
        for (const btn of buttons) btn.hidden = !!query && !btn.dataset.shortcode.includes(query);
      });
      search.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const first = buttons.find((btn) => !btn.hidden);
        if (first) pickReaction(entries[buttons.indexOf(first)]);
      });
      search.addEventListener("click", (e) => e.stopPropagation());
      reactionPicker.append(search, grid);
    }
    reactionPicker.hidden = false;
    if (phone.matches) {
      reactionPicker.style.left = "";
      reactionPicker.style.top = "";
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const width = reactionPicker.offsetWidth;
    const height = reactionPicker.offsetHeight;
    const top = rect.top - height - 6 >= 8 ? rect.top - height - 6 : Math.min(rect.bottom + 6, window.innerHeight - height - 8);
    reactionPicker.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    reactionPicker.style.top = `${Math.max(8, top)}px`;
    (search || reactionPicker.querySelector("button"))?.focus();
  }

  function closeReactionPicker() {
    reactionPicker.hidden = true;
    reactionCallback = null;
  }

  trackSheet(reactionPicker, () => !reactionPicker.hidden, closeReactionPicker);

  document.addEventListener("click", (e) => {
    if (!reactionPicker.hidden && !reactionPicker.contains(e.target)) closeReactionPicker();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !reactionPicker.hidden) closeReactionPicker();
  });
  for (const type of ["wheel", "touchmove"]) {
    msgList.addEventListener(type, () => {
      if (!reactionPicker.hidden) closeReactionPicker();
    }, { passive: true });
  }

  const quickReactionSlots = document.querySelector("#quick-reactions-slots");

  function saveQuickReactions() {
    if (quickReactions.every((emoji, index) => emoji === defaultQuickReactions[index])) savePreference("quickReactions", null);
    else savePreference("quickReactions", JSON.stringify(quickReactions));
  }

  function renderQuickReactionSettings() {
    quickReactionSlots.replaceChildren();
    currentQuickReactions().forEach((emoji, index) => {
      const slot = document.createElement("button");
      slot.type = "button";
      slot.className = "quick-reaction-slot";
      slot.title = `change ${emoji}`;
      slot.setAttribute("aria-label", `quick reaction ${index + 1}: ${emoji}. change`);
      slot.appendChild(makeReactionEmoji(emoji));
      slot.addEventListener("click", (e) => {
        e.stopPropagation();
        openReactionPicker(slot, (picked) => {
          const current = currentQuickReactions();
          const existing = current.indexOf(picked);
          if (existing !== -1 && existing !== index) current[existing] = current[index];
          current[index] = picked;
          quickReactions = current;
          saveQuickReactions();
          renderQuickReactionSettings();
          quickReactionSlots.children[index]?.focus();
        }, { showQuick: false });
      });
      quickReactionSlots.appendChild(slot);
    });
  }

  document.querySelector("#quick-reactions-reset").addEventListener("click", () => {
    quickReactions = [...defaultQuickReactions];
    saveQuickReactions();
    renderQuickReactionSettings();
  });

  renderQuickReactionSettings();
  socket.on("emoji", renderQuickReactionSettings);
  socket.on("emojiUpdate", renderQuickReactionSettings);

  socket.on("pollUpdate", ({ messageId, poll }) => {
    if (currentDm || currentPrivate || switchingDm || !poll) return;
    const message = renderedHistory.find((m) => m.id === messageId);
    if (message) message.poll = poll;
    if (pinnedMessage?.id === messageId) pinnedMessage.poll = poll;
    const card = document.querySelector(`li[data-id="${CSS.escape(messageId)}"] .msg-poll`);
    if (!card || !message) return;
    const stick = atBottom;
    card.replaceWith(buildPoll(message, nameColorFor(message.color, message.username, message.handle)));
    if (stick) scrollToBottom();
  });

  const pollDialog = document.querySelector("#poll-dialog");
  const pollOptionsEl = document.querySelector("#poll-options");
  const pollErrorEl = document.querySelector("#poll-error");

  function addPollOption(value = "") {
    const row = document.createElement("div");
    row.className = "poll-form-option";
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.autocomplete = "off";
    input.value = value;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "poll-form-remove";
    remove.innerHTML = '<i class="ti ti-x" aria-hidden="true"></i>';
    remove.addEventListener("click", () => {
      row.remove();
      syncPollOptions();
      pollOptionsEl.querySelector("input")?.focus();
    });
    row.append(input, remove);
    pollOptionsEl.appendChild(row);
    syncPollOptions();
    return input;
  }

  function syncPollOptions() {
    const rows = [...pollOptionsEl.children];
    rows.forEach((row, i) => {
      row.querySelector("input").placeholder = `option ${i + 1}`;
      row.querySelector("input").setAttribute("aria-label", `option ${i + 1}`);
      row.querySelector("button").setAttribute("aria-label", `remove option ${i + 1}`);
      row.querySelector("button").hidden = rows.length <= 2;
    });
    document.querySelector("#poll-add-option").hidden = rows.length >= 10;
  }

  function openPollDialog() {
    if (currentDm || currentPrivate) return;
    document.querySelector("#poll-form").reset();
    document.querySelector("#poll-submit").disabled = false;
    pollOptionsEl.replaceChildren();
    addPollOption();
    addPollOption();
    pollErrorEl.hidden = true;
    document.querySelector("#poll-dialog-summary").textContent = `posting in #${currentChannel}`;
    if (!pollDialog.open) pollDialog.showModal();
    document.querySelector("#poll-question").focus();
  }

  document.querySelector("#poll-btn").addEventListener("click", openPollDialog);
  document.querySelector("#poll-dialog-close").addEventListener("click", () => pollDialog.close());
  document.querySelector("#poll-cancel").addEventListener("click", () => pollDialog.close());
  document.querySelector("#poll-add-option").addEventListener("click", () => addPollOption().focus());
  document.querySelector("#poll-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (currentDm || currentPrivate) return pollDialog.close();
    const submit = document.querySelector("#poll-submit");
    const channel = currentChannel;
    const payload = {
      channel,
      question: document.querySelector("#poll-question").value,
      options: [...pollOptionsEl.querySelectorAll("input")].map((input) => input.value),
      duration: Number(document.querySelector("#poll-duration").value),
      anonymous: document.querySelector("#poll-anonymous").checked,
    };
    submit.disabled = true;
    pollErrorEl.hidden = true;
    socket.emit("createPoll", payload, (result) => {
      submit.disabled = false;
      if (result?.error) {
        pollErrorEl.textContent = result.error;
        pollErrorEl.hidden = false;
        return;
      }
      pollDialog.close();
      if (channelSlowmode(channel) && !skipsSlowmode()) startSlowmodeWait(channel, channelSlowmode(channel));
    });
  });

  socket.on("slowmodeWait", (seconds) => {
    if (Number.isFinite(seconds) && seconds > 0 && !currentDm && !currentPrivate) startSlowmodeWait(currentChannel, seconds);
  });

  socket.on("reactionUpdate", (update) => {
    if (currentDm || currentPrivate || switchingDm) return;
    applyReactions(update);
  });

  socket.on("pcReactions", (update) => {
    if (update.privateChannelId !== currentPrivate || switchingDm) return;
    applyReactions(update);
  });

  function applyReactions({ messageId, reactions }) {
    const message = renderedHistory.find((m) => m.id === messageId);
    if (message) message.reactions = reactions;
    const bar = document.querySelector(`li[data-id="${CSS.escape(messageId)}"] .msg-reactions`);
    if (!bar) return;
    const stick = atBottom;
    bar.replaceWith(buildReactions({ id: messageId, reactions }));
    if (stick) scrollToBottom();
  }

  function makeRedCheckBadge(
    size,
    tooltip = "this checkmark is only held by my wife and z. you cannot get it.",
  ) {
    return makeBadge("https://cdn.chattm.app/verified_red.png", size, tooltip);
  }

  function myShownBadge() {
    const has = { owner: role === "owner", red: myRedVerified, verified: myVerified };
    if (myBadgeDisplay === "none") return null;
    if (myBadgeDisplay && (["admin", "owner"].includes(role) || has[myBadgeDisplay])) return myBadgeDisplay;
    return ["owner", "red", "verified"].find((kind) => has[kind]) ?? null;
  }

  function makeVerificationBadge(kind, size) {
    if (kind === "owner") return makeBadge(BADGE_IMAGES.owner, size, "this user is verified to be the owner of chat™");
    if (kind === "red") return makeRedCheckBadge(size);
    if (kind === "verified") return makeBadge(BADGE_IMAGES.verified, size, "this user has been verified");
    return null;
  }

  function makeBadge(src, size, tooltip) {
    const wrap = document.createElement("span");
    wrap.className = "badge-wrap";
    wrap.dataset.tooltip = tooltip;
    const img = document.createElement("img");
    img.src = src;
    img.style.cssText = `width:${size}px;height:${size}px;vertical-align:middle;margin-left:4px;position:relative;top:-2px`;
    wrap.appendChild(img);
    return wrap;
  }

  function deferredMedia(isVideo, create) {
    if (!displayPrefs.dataSaver) return create();
    const reveal = document.createElement("button");
    reveal.type = "button";
    reveal.className = "media-reveal";
    const icon = document.createElement("i");
    icon.className = `ti ti-${isVideo ? "movie" : "photo"}`;
    icon.setAttribute("aria-hidden", "true");
    reveal.append(icon, document.createTextNode(isVideo ? "show video" : "show image"));
    reveal.addEventListener("click", (e) => {
      e.stopPropagation();
      reveal.replaceWith(create());
    });
    return reveal;
  }

  function buildMsgText(data, color) {
    const text = document.createElement("span");
    text.className = "msg-text";
    text.appendChild(renderFormatting(parseFormatting(data.text), flags[color] ? null : color, data.time));
    highlightKeywords(text);
    return text;
  }

  function pollTimeLeft(endsAt) {
    const minutes = Math.ceil((endsAt - Date.now()) / 60000);
    if (minutes <= 1) return "ends in <1m";
    if (minutes < 60) return `ends in ${minutes}m`;
    if (minutes < 48 * 60) return `ends in ${Math.round(minutes / 60)}h`;
    return `ends in ${Math.round(minutes / 1440)}d`;
  }

  function buildPoll(data, color) {
    const poll = data.poll;
    const card = document.createElement("div");
    card.className = "msg-poll" + (poll.ended ? " ended" : "");
    card.dataset.endsAt = poll.endsAt;
    const question = document.createElement("div");
    question.className = "poll-question";
    const icon = document.createElement("i");
    icon.className = "ti ti-chart-bar";
    icon.setAttribute("aria-hidden", "true");
    question.append(icon, renderFormatting(parseFormatting(data.text || ""), flags[color] ? null : color, data.time));
    card.appendChild(question);
    const top = Math.max(0, ...poll.options.map((o) => o.count));
    const list = document.createElement("div");
    list.className = "poll-options";
    for (const option of poll.options) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "poll-option";
      const mine = poll.myVote === option.position;
      row.classList.toggle("mine", mine);
      row.classList.toggle("winner", poll.ended && top > 0 && option.count === top);
      row.disabled = poll.ended;
      row.setAttribute("aria-pressed", String(mine));
      const percent = poll.total ? Math.round((option.count / poll.total) * 100) : 0;
      row.style.setProperty("--poll-fill", `${percent}%`);
      if (option.voters?.length) {
        row.title = option.voters.join(", ") + (option.count > option.voters.length ? ` and ${option.count - option.voters.length} more` : "");
      }
      const label = document.createElement("span");
      label.className = "poll-option-text";
      for (const part of option.text.split(/(:[a-z0-9_-]+:)/)) {
        if (!part) continue;
        label.appendChild(/^:[a-z0-9_-]+:$/.test(part) ? functioninglinks(part, null, data.time) : document.createTextNode(part));
      }
      const count = document.createElement("span");
      count.className = "poll-option-count";
      count.textContent = `${option.count} · ${percent}%`;
      row.append(label, count);
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        socket.emit("votePoll", { messageId: data.id, position: mine ? null : option.position }, (result) => {
          if (result?.error) showToast(result.error, "error");
        });
      });
      list.appendChild(row);
    }
    card.appendChild(list);
    const meta = document.createElement("div");
    meta.className = "poll-meta";
    const status = document.createElement("span");
    status.className = "poll-status";
    status.textContent = [poll.anonymous ? "anonymous" : null, poll.ended ? "ended" : pollTimeLeft(poll.endsAt),
      `${poll.total} ${poll.total === 1 ? "vote" : "votes"}`].filter(Boolean).join(" · ");
    meta.appendChild(status);
    if (!poll.ended && (poll.mine || ["mod", "admin", "owner"].includes(role))) {
      const end = document.createElement("button");
      end.type = "button";
      end.className = "poll-end";
      end.textContent = "end poll";
      end.addEventListener("click", (e) => {
        e.stopPropagation();
        socket.emit("endPoll", { messageId: data.id }, (result) => {
          if (result?.error) showToast(result.error, "error");
        });
      });
      meta.appendChild(end);
    }
    card.appendChild(meta);
    return card;
  }

  setInterval(() => {
    for (const card of document.querySelectorAll(".msg-poll:not(.ended)")) {
      const status = card.querySelector(".poll-status");
      const message = renderedHistory.find((m) => m.id === card.closest("li")?.dataset.id);
      if (status && message?.poll) {
        status.textContent = [message.poll.anonymous ? "anonymous" : null, pollTimeLeft(message.poll.endsAt),
          `${message.poll.total} ${message.poll.total === 1 ? "vote" : "votes"}`].filter(Boolean).join(" · ");
      }
    }
  }, 60000);

  function renderFormatting(nodes, color, time) {
    const fragment = document.createDocumentFragment();
    const tags = { bold: "strong", italic: "em", strike: "s", code: "code", block: "code", spoiler: "span" };
    for (const node of nodes) {
      if (node.type === "text") {
        fragment.appendChild(document.createTextNode(node.text));
      } else if (node.type === "link" || node.type === "atom") {
        fragment.appendChild(functioninglinks(node.text, color, time));
      } else {
        const element = document.createElement(tags[node.type]);
        if (node.children) element.appendChild(renderFormatting(node.children, color, time));
        else element.textContent = node.text;
        if (node.type === "block") element.className = "msg-code-block";
        fragment.appendChild(node.type === "spoiler" ? makeSpoiler(element) : element);
      }
    }
    return fragment;
  }

  function makeSpoiler(content) {
    content.className = "spoiler-content";
    const spoiler = document.createElement("span");
    spoiler.className = "spoiler";
    spoiler.tabIndex = 0;
    spoiler.setAttribute("role", "button");
    spoiler.setAttribute("aria-label", "show spoiler");
    spoiler.appendChild(content);
    const reveal = (event) => {
      if (spoiler.classList.contains("revealed")) return;
      if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      spoiler.classList.add("revealed");
      spoiler.removeAttribute("role");
      spoiler.removeAttribute("tabindex");
      spoiler.removeAttribute("aria-label");
    };
    spoiler.addEventListener("click", reveal);
    spoiler.addEventListener("keydown", reveal);
    return spoiler;
  }

  function placeContentEditedLabel(content, data) {
    content.querySelector(":scope > .msg-edited")?.remove();
    if (!data.editedAt) return;
    const label = makeEditedLabel(data);
    const text = content.querySelector(":scope > .msg-text");
    if (text) text.after(label);
    else content.prepend(label);
  }

  function buildMsgContent(data, color) {
    const content = document.createElement("div");
    content.className = "msg-content";
    if (data.poll) content.appendChild(buildPoll(data, color));
    else if (data.text) content.appendChild(buildMsgText(data, color));
    if (data.image) {
      const videoExtensions = /\.(mp4|mov|avi|webm|mkv|flv|wmv|m4v)(\?.*)?$/i
      const isVideo = videoExtensions.test(data.image)
      content.appendChild(deferredMedia(isVideo, () => {
        if (isVideo) {
          const video = document.createElement('video')
          video.src = data.image
          video.controls = true
          video.style.display = 'block'
          video.style.marginTop = '8px'
          video.style.maxWidth = '500px'
          video.style.maxHeight = '400px'
          video.style.borderRadius = "8px"
          return video
        }
        const img = document.createElement("img");
        img.src = data.image;
        img.addEventListener("click", () => lightbox(data.image));
        return img;
      }));
    }
    if (canReact(data)) content.appendChild(buildReactions(data));
    return content;
  }

  function dayKey(time) {
    const date = new Date(time);
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  function dayLabel(time) {
    const date = new Date(time);
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (dayKey(date) === dayKey(today)) return "today";
    if (dayKey(date) === dayKey(yesterday)) return "yesterday";
    const options = { weekday: "short", month: "short", day: "numeric" };
    if (date.getFullYear() !== today.getFullYear()) options.year = "numeric";
    return date.toLocaleDateString(undefined, options).toLowerCase();
  }

  function makeDayDivider(time) {
    const divider = document.createElement("li");
    divider.className = "day-divider";
    divider.dataset.day = dayKey(time);
    divider.setAttribute("role", "separator");
    const label = document.createElement("span");
    label.textContent = dayLabel(time);
    divider.appendChild(label);
    return divider;
  }

  function startsNewDay(data) {
    const last = document.querySelector("#chat-pane > ul").lastElementChild;
    if (last?.dataset.day === dayKey(data.time)) return false;
    appendMessage(makeDayDivider(data.time));
    return true;
  }

  function tidyDayDividers() {
    for (const divider of document.querySelectorAll("#chat-pane > ul > .day-divider")) {
      const next = divider.nextElementSibling;
      if (!next || next.dataset.day !== divider.dataset.day || next.classList.contains("day-divider")) divider.remove();
    }
  }

  function renderMessage(data) {
    const newDay = startsNewDay(data);
    if (data.system && data.privateChannelId) {
      const li = document.createElement("li");
      li.className = "msg-system";
      li.dataset.id = data.id;
      li.dataset.day = dayKey(data.time);
      li.textContent = data.text;
      li.title = new Date(data.time).toLocaleString();
      lastMsgMeta = null;
      appendMessage(li);
      return;
    }
    const profileUsername = data.profileUsername || data.handle || data.username;
    const ausername = data.authorBlocked ? "blocked" : data.username;
    const color = data.authorBlocked ? "var(--muted)" : nameColorFor(data.color, ausername, data.handle);

    const isContinuation =
      !newDay &&
      displayPrefs.density !== "separate" &&
      lastMsgMeta &&
      lastMsgMeta.username === ausername &&
      lastMsgMeta.handle === (data.handle ?? null) &&
      data.time - lastMsgMeta.time < 5 * 60 * 1000 &&
      !data.replyTo &&
      !data.via &&
      !lastMsgMeta.via;

    lastMsgMeta = { username: ausername, handle: data.handle ?? null, time: data.time, via: data.via || null };

    if (isContinuation) {
      const li = document.createElement("li");
      li.className = "msg-cont";
      li.dataset.id = data.id;
      li.dataset.day = dayKey(data.time);
      li.classList.toggle("msg-pinned", !!data.pinned);
      const content = buildMsgContent(data, color);
      placeContentEditedLabel(content, data);
      li.appendChild(content);
      if (!data.system) {
        const actions = document.createElement("div");
        actions.className = "msg-hover-actions";
        actions.appendChild(makeReplyButton(data));
        if (canReact(data)) actions.appendChild(makeReactButton(data));
        li.appendChild(actions);
      }
      li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openMessageContextMenu(li, data, (!!handle && data.handle === handle) || isOwner);
      });
      onLongPress(li, () => openMessageContextMenu(li, data, (!!handle && data.handle === handle) || isOwner));
      appendMessage(li);
      return;
    }

    const li = document.createElement("li");
    li.className = "msg";
    li.dataset.id = data.id;
    li.dataset.day = dayKey(data.time);
    li.classList.toggle("msg-pinned", !!data.pinned);

    // left: avatar or initial placeholder
    const avatarCol = document.createElement("div");
    avatarCol.className = "msg-avatar";
    if (data.authorBlocked) {
      avatarCol.appendChild(makeBlockedAvatar("avatar-placeholder"));
    } else if (data.avatar) {
      const av = document.createElement("img");
      av.src = data.avatar;
      av.className = "avatar";
      avatarCol.appendChild(av);
    } else {
      const placeholder = document.createElement("div");
      placeholder.className = "avatar-placeholder";
      placeholder.textContent = (ausername || "?")[0];
      placeholder.style.backgroundColor = `hsl(${nameHash(ausername) % 360}, 55%, 38%)`;
      avatarCol.appendChild(placeholder);
    }
    window.applyAvatarRing(avatarCol.firstChild, data.avatarRing);
    avatarCol.style.cursor = "pointer";
    avatarCol.addEventListener("click", (e) => {
      e.stopPropagation();
      openProfileCard(profileUsername, e.currentTarget);
    });
    li.appendChild(avatarCol);

    // right: body
    const body = document.createElement("div");
    body.className = "msg-body";

    const replyRef = buildReplyRef(data);
    if (replyRef) body.appendChild(replyRef);

    // header row: username + badges + time
    const header = document.createElement("div");
    header.className = "msg-header";

    const namespan = document.createElement("span");
    namespan.className = "msg-username";
    const nametext = document.createElement("span");
    if (data.authorBlocked) nametext.classList.add("blocked-name");
    else applyFlagColor(nametext, color);
    nametext.textContent = ausername;
    namespan.appendChild(nametext);
    if (!data.authorBlocked && data.isToken)
      namespan.appendChild(
        makeBadge(
          "https://cdn.chattm.app/verified_owner.png",
          14,
          "this user is verified to be the owner of chat™",
        ),
      );
    else if (!data.authorBlocked && data.redVerified) namespan.appendChild(makeRedCheckBadge(14));
    else if (!data.authorBlocked && data.verified)
      namespan.appendChild(
        makeBadge(
          "https://cdn.chattm.app/verified.png",
          14,
          "this user has been verified",
        ),
      );
    namespan.style.cursor = "pointer";
    namespan.addEventListener("click", (e) => {
      e.stopPropagation();
      openProfileCard(profileUsername, e.currentTarget);
    });
    header.appendChild(namespan);

    const timespan = document.createElement("span");
    timespan.className = "msg-time";
    timespan.textContent = formatMessageTime(data.time);
    header.appendChild(timespan);
    if (data.via === "mcp") header.appendChild(makeViaLabel());
    if (data.editedAt) header.appendChild(makeEditedLabel(data));
    if (data.pinned) header.appendChild(makePinnedLabel());
    if (!data.system) header.appendChild(makeReplyButton(data));
    if (canReact(data)) header.appendChild(makeReactButton(data));
    body.appendChild(header);

    body.appendChild(buildMsgContent(data, color));
    li.appendChild(body);

    li.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openMessageContextMenu(li, data, (!!handle && data.handle === handle) || isOwner);
    });
    onLongPress(li, () => openMessageContextMenu(li, data, (!!handle && data.handle === handle) || isOwner));

    appendMessage(li);
  }

  function openMessageContextMenu(li, message, canDelete) {
    if (message.conversationId) canDelete = message.mine;
    else if (currentPrivate) canDelete = !message.system && (message.mine || privateRank === "creator" || privateRank === "manager");
    const menu = document.querySelector("#message-context-menu");
    if (phone.matches && menu.classList.contains("open")) return;
    const rect = li.getBoundingClientRect();
    const replyBtn = document.querySelector("#ctx-reply-btn");
    replyBtn.onclick = () => {
      startReply(message.id);
      menu.classList.remove("open");
    };

    const copyBtn = document.querySelector("#ctx-copy-btn");
    copyBtn.style.display = message.text ? "" : "none";
    copyBtn.onclick = async () => {
      menu.classList.remove("open");
      try {
        await navigator.clipboard.writeText(plainText(message.text));
        showToast("text copied", "success");
      } catch {
        showToast("couldn't copy the text", "error");
      }
    };

    const reactBtn = document.querySelector("#ctx-react-btn");
    reactBtn.style.display = canReact(message) ? "" : "none";
    reactBtn.onclick = (e) => {
      e.stopPropagation();
      menu.classList.remove("open");
      openReactionPicker(li, (emoji) => reactTo(message.id, emoji));
    };

    const quick = document.querySelector("#ctx-quick");
    quick.replaceChildren();
    quick.hidden = !canReact(message);
    for (const emoji of currentQuickReactions()) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("aria-label", `react with ${emoji}`);
      btn.appendChild(makeReactionEmoji(emoji));
      btn.onclick = () => {
        menu.classList.remove("open");
        reactTo(message.id, emoji);
      };
      quick.appendChild(btn);
    }
    const moreReactions = document.createElement("button");
    moreReactions.type = "button";
    moreReactions.setAttribute("aria-label", "more reactions");
    moreReactions.innerHTML = '<i class="ti ti-plus" aria-hidden="true"></i>';
    moreReactions.onclick = reactBtn.onclick;
    quick.appendChild(moreReactions);

    const linkBtn = document.querySelector("#ctx-link-btn");
    linkBtn.style.display = currentDm || message.conversationId || message.system ? "none" : "";
    linkBtn.onclick = async () => {
      menu.classList.remove("open");
      try {
        await navigator.clipboard.writeText(`${window.location.origin}/?message=${message.id}`);
        showToast("link copied", "success");
      } catch {
        showToast("couldn't copy the link", "error");
      }
    };

    const reportBtn = document.querySelector("#ctx-report-btn");
    const canReport = !message.system && (message.conversationId || message.privateChannelId ? !message.mine : message.username?.toLowerCase() !== username?.toLowerCase());
    reportBtn.style.display = canReport ? "" : "none";
    reportBtn.onclick = () => {
      openReportForm({ message });
      menu.classList.remove("open");
    };

    const editBtn = document.querySelector("#ctx-edit-btn");
    editBtn.style.display = canEditMessage(message) ? "" : "none";
    editBtn.onclick = () => {
      menu.classList.remove("open");
      openEditor(message.id);
    };

    const pinBtn = document.querySelector("#ctx-pin-btn");
    const canPin = !message.conversationId && !message.system && !currentDm &&
      (currentPrivate ? canPrivate("pin") : ["mod", "admin", "owner"].includes(role));
    pinBtn.style.display = canPin ? "" : "none";
    pinBtn.innerHTML = message.pinned
      ? '<i class="ti ti-pinned-off"></i> unpin message'
      : '<i class="ti ti-pin"></i> pin message';
    pinBtn.onclick = () => {
      menu.classList.remove("open");
      setPinned(message.id, !message.pinned);
    };

    const deleteBtn = document.querySelector("#ctx-delete-btn");
    deleteBtn.style.display = canDelete ? "" : "none";
    deleteBtn.onclick = () => {
      if (message.conversationId) {
        dmRequest("dmDelete", { conversationId: message.conversationId, messageId: message.id })
          .catch(error => showToast(error.message, "error"));
      } else if (currentPrivate) {
        dmRequest("pcDelete", { messageId: message.id }).catch(error => showToast(error.message, "error"));
      } else socket.emit("deleteMessage", message.id);
      menu.classList.remove("open");
    };

    menu.classList.add("open");
    if (phone.matches) {
      openMessageSheet(menu, li);
      return;
    }
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 12))}px`;
    menu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 12))}px`;
  }

  let liftedMessage = null;

  function openMessageSheet(menu, li) {
    menu.style.left = "";
    menu.style.top = "";
    liftedMessage = li;
    li.classList.add("lifted");
  }

  trackSheet(document.querySelector("#message-context-menu"),
    () => document.querySelector("#message-context-menu").classList.contains("open"),
    () => document.querySelector("#message-context-menu").classList.remove("open"),
    { onClose: () => liftedMessage?.classList.remove("lifted") });

  document.addEventListener("click", (e) => {
    const ctxMenu = document.querySelector("#message-context-menu");
    if (!ctxMenu.contains(e.target)) ctxMenu.classList.remove("open");
  });

  document.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("li"))
      document.querySelector("#message-context-menu").classList.remove("open");
  });

socket.on("messageDeleted", (messageId) => {
    if (currentDm || currentPrivate || switchingDm) return;
    const li = document.querySelector(`li[data-id="${messageId}"]`);
    if (!li) return;
    
    const nextLi = li.nextElementSibling;
    
    li.remove();
    tidyDayDividers();
    
    const deletedIndex = renderedHistory.findIndex(m => m.id === messageId);
    if (deletedIndex !== -1) {
      renderedHistory.splice(deletedIndex, 1);
    }
    
    const allVisibleMessages = document.querySelectorAll("ul li[data-id]");
    if (allVisibleMessages.length > 0) {
      const lastVisibleLi = allVisibleMessages[allVisibleMessages.length - 1];
      const lastVisibleId = lastVisibleLi.dataset.id;
      const lastVisibleMsg = renderedHistory.find(m => m.id === lastVisibleId);
      if (lastVisibleMsg) {
        lastMsgMeta = { username: lastVisibleMsg.username, handle: lastVisibleMsg.handle ?? null, time: lastVisibleMsg.time, via: lastVisibleMsg.via || null };
      } else {
        lastMsgMeta = null;
      }
    } else {
      lastMsgMeta = null;
    }
    
    let currentLi = nextLi;
    while (currentLi && currentLi.classList.contains("msg-cont")) {
      const currentId = currentLi.dataset.id;
      const currentMsg = renderedHistory.find(m => m.id === currentId);
      
      if (currentMsg) {
        let prevLi = currentLi.previousElementSibling;
        let prevMsg = null;
        
        if (prevLi) {
          const prevId = prevLi.dataset.id;
          prevMsg = renderedHistory.find(m => m.id === prevId);
        }
        
        const shouldStillBeContinuation = prevLi && prevMsg &&
          prevMsg.username === currentMsg.username &&
          (prevMsg.handle ?? null) === (currentMsg.handle ?? null) &&
          currentMsg.time - prevMsg.time < 5 * 60 * 1000 &&
          !currentMsg.replyTo &&
          !currentMsg.via &&
          !prevMsg.via;
        
        if (!shouldStillBeContinuation) {
          const nextSibling = currentLi.nextElementSibling;
          const color = nameColorFor(currentMsg.color, currentMsg.username, currentMsg.handle);
          
          const newLi = document.createElement("li");
          newLi.className = "msg";
          newLi.dataset.id = currentMsg.id;
          newLi.dataset.day = dayKey(currentMsg.time);
          
          const avatarCol = document.createElement("div");
          avatarCol.className = "msg-avatar";
          if (currentMsg.avatar) {
            const av = document.createElement("img");
            av.src = currentMsg.avatar;
            av.className = "avatar";
            avatarCol.appendChild(av);
          } else {
            const placeholder = document.createElement("div");
            placeholder.className = "avatar-placeholder";
            placeholder.textContent = (currentMsg.username || "?")[0];
            placeholder.style.backgroundColor = `hsl(${nameHash(currentMsg.username) % 360}, 55%, 38%)`;
            avatarCol.appendChild(placeholder);
          }
          window.applyAvatarRing(avatarCol.firstChild, currentMsg.avatarRing);
          avatarCol.style.cursor = "pointer";
          avatarCol.addEventListener("click", (e) => {
            e.stopPropagation();
            openProfileCard(currentMsg.handle || currentMsg.username, e.currentTarget);
          });
          newLi.appendChild(avatarCol);
          
          // Body
          const body = document.createElement("div");
          body.className = "msg-body";
          
          const replyRef = buildReplyRef(currentMsg);
          if (replyRef) body.appendChild(replyRef);
          
          // Header
          const header = document.createElement("div");
          header.className = "msg-header";
          
          const namespan = document.createElement("span");
          namespan.className = "msg-username";
          const nametext = document.createElement("span");
          applyFlagColor(nametext, color);
          nametext.textContent = currentMsg.username;
          namespan.appendChild(nametext);
          if (currentMsg.isToken)
            namespan.appendChild(
              makeBadge(
                "https://cdn.chattm.app/verified_owner.png",
                14,
                "this user is verified to be the owner of chat™",
              ),
            );
          else if (currentMsg.redVerified) namespan.appendChild(makeRedCheckBadge(14));
          else if (currentMsg.verified)
            namespan.appendChild(
              makeBadge(
                "https://cdn.chattm.app/verified.png",
                14,
                "this user has been verified",
              ),
            );
          namespan.style.cursor = "pointer";
          namespan.addEventListener("click", (e) => {
            e.stopPropagation();
            openProfileCard(currentMsg.handle || currentMsg.username, e.currentTarget);
          });
          header.appendChild(namespan);
          
          const timespan = document.createElement("span");
          timespan.className = "msg-time";
          timespan.textContent = formatMessageTime(currentMsg.time);
          header.appendChild(timespan);
          if (currentMsg.via === "mcp") header.appendChild(makeViaLabel());
          if (!currentMsg.system) header.appendChild(makeReplyButton(currentMsg));
          if (canReact(currentMsg)) header.appendChild(makeReactButton(currentMsg));
          body.appendChild(header);
          
          body.appendChild(buildMsgContent(currentMsg, color));
          newLi.appendChild(body);
          
          newLi.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            openMessageContextMenu(newLi, currentMsg, (!!handle && currentMsg.handle === handle) || isOwner);
          });
          onLongPress(newLi, () => openMessageContextMenu(newLi, currentMsg, (!!handle && currentMsg.handle === handle) || isOwner));
          
          currentLi.replaceWith(newLi);
          currentLi = nextSibling;
        } else {
          currentLi = currentLi.nextElementSibling;
        }
      } else {
        currentLi = currentLi.nextElementSibling;
      }
    }
  });
  // user renamed status
  socket.on("userRenamed", ({ from, to }) => {
    username = to;
    updateProfileBtn();
    refreshAccountSettings();
    showStatus(`changed username to ${to}`, "hotpink");
    setTimeout(hideStatus, 3000);
  });

  // cdn/image stuff
  async function uploadFile(file, conversationId = null) {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("username", username);
    const res = await fetch(
      conversationId ? `/dm/upload?conversationId=${encodeURIComponent(conversationId)}` : `${window.location.origin}/upload`,
      {
        method: "POST",
        body: formData,
        credentials: 'same-origin'
      },
    );
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || "upload failed");
    return result;
  }

  // links show up as links in chat
  function functioninglinks(text, color, time) {
    const tokenRegex = /(https?:\/\/[^\s]+|\/dm\/files\/[a-f0-9-]{36}(?:\.[a-z0-9]+)?)|(@[a-zA-Z0-9_-]+)|(:[a-z0-9_-]+:)/g;
    const parts = text.split(tokenRegex).filter((p) => p !== undefined);
    const fragment = document.createDocumentFragment();

    const imageExtensions = /\.(jpg|jpeg|png|gif|webp|bmp|svg)(\?.*)?$/i;
    const videoExtensions = /\.(mp4|mov|avi|webm|mkv|flv|wmv|m4v)(\?.*)?$/i;


    for (const part of parts) {
      if (!part) continue;
      if (linkedMessageId(part)) {
        const a = document.createElement("a");
        a.href = part;
        a.className = "message-link";
        const icon = document.createElement("i");
        icon.className = "ti ti-message";
        icon.setAttribute("aria-hidden", "true");
        a.append(icon, "view message");
        a.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          event.stopPropagation();
          openMessage(linkedMessageId(part));
        });
        fragment.appendChild(a);
      } else if (/^(https?:\/\/|\/dm\/files\/)/.test(part)) {
        if (videoExtensions.test(part)) {
          const a = document.createElement("a");
          a.href = part;
          a.textContent = part;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.style.color = color;
          fragment.appendChild(a);

          fragment.appendChild(deferredMedia(true, () => {
            const video = document.createElement('video');
            video.src = part;
            video.controls = true;
            video.style.display = 'block';
            video.style.maxWidth = '500px';
            video.style.maxHeight = '400px';
            video.style.marginTop = '8px';
            video.style.marginBottom = '8px';
            video.style.borderRadius = '8px';
            return video;
          }));
        }
        else if (imageExtensions.test(part)) {
          const a = document.createElement("a");
          a.href = part;
          a.textContent = part;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.style.color = color;
          fragment.appendChild(a);

          fragment.appendChild(deferredMedia(false, () => {
            const img = document.createElement('img')
            img.src = part
            img.className = 'embedded-image'
            img.alt = 'image'
            img.style.maxWidth = '400px'
            img.style.maxHeight = "300px"
            img.style.display = 'block'
            img.style.marginTop = '8px'
            img.style.marginBottom = '8px'
            img.style.borderRadius = '8px'
            img.style.cursor = 'pointer'
            img.addEventListener('click', () => lightbox(part))
            return img
          }))
        } else {
          const a = document.createElement("a");
          a.href = part;
          a.textContent = part;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.style.color = color;
          fragment.appendChild(a);
        }
      } else if (/^@[a-zA-Z0-9_-]+$/.test(part)) {
        const span = document.createElement("span");
        span.className = "mention";
        span.textContent = part;
        span.setAttribute("role", "button");
        span.tabIndex = 0;
        span.setAttribute("aria-label", `view ${part}'s profile`);
        const at = Number.isFinite(time) ? time : Date.parse(time);
        const open = (event) => {
          event.preventDefault();
          event.stopPropagation();
          openProfileCard(part.slice(1).toLowerCase(), span, Number.isFinite(at) ? at : undefined);
        };
        span.addEventListener("click", open);
        span.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") open(event);
        });
        fragment.appendChild(span);
      } else if (/^:[a-z0-9_-]+:$/.test(part) && customEmoji[part]) {
        const img = document.createElement("img");
        img.src = customEmoji[part];
        img.className = "custom-emoji";
        img.title = part;
        img.alt = part;
        fragment.appendChild(img);
      } else {
        fragment.appendChild(document.createTextNode(part));
      }
    }
    return fragment;
  }

  // upload error stuff
  function showError(msg) {
    const e = document.querySelector("#upload-error");
    e.textContent = msg;
    e.style.display = "block";
    setTimeout(() => {
      e.style.display = "none";
      e.textContent = "";
    }, 3000);
  }

  // status stuff

  // beep
  function getaudioctx() {
    if (!audioctx) {
      audioctx = new AudioContext();
    }
    if (audioctx.state === "suspended") {
      audioctx.resume();
    }
    return audioctx;
  }
  function beep() {
    playNotificationSound(soundPrefs.sound);
  }

  function playNotificationSound(kind) {
    const volume = soundPrefs.volume / 100;
    if (!volume) return;
    const ctx = getaudioctx();
    const start = ctx.currentTime;
    const tone = (frequency, endFrequency, at, length, type, level) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.setValueAtTime(frequency, start + at);
      if (endFrequency) osc.frequency.exponentialRampToValueAtTime(endFrequency, start + at + length);
      gain.gain.setValueAtTime(level * volume, start + at);
      gain.gain.exponentialRampToValueAtTime(0.001, start + at + length);
      osc.start(start + at);
      osc.stop(start + at + length);
    };
    if (kind === "chime") {
      tone(660, null, 0, 0.25, "triangle", 0.35);
      tone(880, null, 0.12, 0.35, "triangle", 0.3);
    } else if (kind === "pop") {
      tone(900, 280, 0, 0.09, "sine", 0.45);
    } else {
      tone(440, null, 0, 0.2, "sine", 0.3);
    }
  }

  // sign out button thingys
  document.querySelector("#signout").addEventListener("click", () => {
    window.location.href = `/signout`;
  });

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KB";
    if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + " MB";
    return (bytes / 1024 ** 3).toFixed(2) + " GB";
  }

  function statTile(value, label, big = false) {
    const tile = document.createElement("div");
    tile.className = "stat-tile" + (big ? " stat-tile-big" : "");
    const number = document.createElement("strong");
    number.textContent = value;
    const name = document.createElement("span");
    name.textContent = label;
    tile.append(number, name);
    return tile;
  }

  function statsSection(title, ...children) {
    const section = document.createElement("div");
    section.className = "stats-group";
    const heading = document.createElement("h4");
    heading.className = "stats-heading";
    heading.textContent = title;
    section.append(heading, ...children);
    return section;
  }

  function messageActivity(hourly) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const day = new Date(today);
      day.setDate(today.getDate() - i);
      days.push({ start: day.getTime(), count: 0 });
    }
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    let week = 0;
    for (const { hour, count } of hourly || []) {
      if (hour >= weekStart.getTime()) week += count;
      for (let i = days.length - 1; i >= 0; i--) {
        if (hour >= days[i].start) {
          days[i].count += count;
          break;
        }
      }
    }
    return { days, today: days[days.length - 1].count, week };
  }

  function statsChart(days) {
    const chart = document.createElement("div");
    chart.className = "stats-chart";
    chart.setAttribute("role", "img");
    const max = Math.max(1, ...days.map((d) => d.count));
    const labels = [];
    for (const day of days) {
      const date = new Date(day.start);
      const label = `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" }).toLowerCase()} · ${day.count} ${day.count === 1 ? "message" : "messages"}`;
      labels.push(label);
      const column = document.createElement("div");
      column.className = "stats-chart-col";
      column.title = label;
      const bar = document.createElement("div");
      bar.className = "stats-chart-bar" + (day.count ? "" : " empty");
      bar.style.height = `${Math.max(day.count ? 4 : 2, (day.count / max) * 100)}%`;
      const track = document.createElement("div");
      track.className = "stats-chart-track";
      track.appendChild(bar);
      const weekday = document.createElement("span");
      weekday.textContent = date.toLocaleDateString(undefined, { weekday: "narrow" }).toLowerCase();
      column.append(track, weekday);
      chart.appendChild(column);
    }
    chart.setAttribute("aria-label", `messages over the last 14 days: ${labels.join(", ")}`);
    return chart;
  }

  function loadStats() {
    const content = document.querySelector("#stats-content");
    content.innerHTML = '<span class="stats-loading">loading...</span>';
    fetch("/stats")
      .then((r) => r.json())
      .then((data) => {
        if (data.disabled) {
          content.innerHTML = '<span class="stats-loading">stats have been disabled for this instance.</span>';
          return;
        }
        const activity = messageActivity(data.hourly);
        const caption = document.createElement("span");
        caption.className = "stats-caption";
        caption.textContent = "last 14 days";
        const tiles = document.createElement("div");
        tiles.className = "stats-tiles stats-tiles-3";
        tiles.append(
          statTile(activity.today.toLocaleString(), "today", true),
          statTile(activity.week.toLocaleString(), "this week", true),
          statTile(data.messages.toLocaleString(), "all time", true),
        );
        const community = document.createElement("div");
        community.className = "stats-tiles";
        community.append(
          statTile(data.users.toLocaleString(), "accounts"),
          statTile((data.channels ?? 0).toLocaleString(), "channels"),
          statTile((data.reactions ?? 0).toLocaleString(), "reactions"),
          statTile((data.polls ?? 0).toLocaleString(), "polls"),
          statTile(data.emoji.toLocaleString(), "custom emoji"),
          statTile(data.uploads.toLocaleString(), "images"),
          statTile(formatBytes(data.totalSize), "storage"),
        );
        content.replaceChildren(
          statsSection("messages", tiles, statsChart(activity.days), caption),
          statsSection("community", community),
        );
      })
      .catch(() => {
        content.innerHTML = '<span class="stats-loading">failed to load</span>';
      });
  }

  settingsPanel.addEventListener("settingssection", (e) => {
    if (e.detail === "stats") loadStats();
  });

  socket.on("statsVisibility", () => {
    if (settingsSection === "stats" && settingsPanel.style.display !== "none") loadStats();
  });

  // banned
  socket.on("banned", (reason) => {
    // useless localStorage.setItem('banned', reason || 'no reason given')
    location.reload();
  });

  socket.on("kicked", (reason) => {
    // /kicked clears the session cookie server-side and shows the reason page
    window.location.href =
      "/kicked?reason=" + encodeURIComponent(reason || "no reason given");
  });

  // an iq too high?
  // join/leave messages/system messages

  // the ban / maintenance / login screens are served server-side at GET /, so
  // for these connect errors we just reload and let the server route us
  socket.on("connect_error", (err) => {
    if (err.message === "not authenticated" || err.message === "session expired") {
      window.location.href = "/signout";
      return;
    }
    if (err.message === "maintenance" || err.message === "banned") {
      location.reload();
      return;
    }
    if (err.message === "rate limited") return; // socket.io will retry automatically
    // for transient errors, let socket.io reconnect automatically
  });

  socket.on("maintenance", (enabled) => {
    // server flips maintenance on and disconnects us; reload → maintenance page
    if (enabled) location.reload();
  });

  // user list client side stuff
  let mentionCandidates = [];

  function matchMentions(partial, limit) {
    const lower = partial.toLowerCase();
    const scored = [];
    for (const candidate of mentionCandidates) {
      const byHandle = candidate.handle.startsWith(lower);
      const byName = !byHandle && String(candidate.name || "").toLowerCase().split(/[\s-]+/).some((word) => word.startsWith(lower));
      if (byHandle || byName) scored.push({ candidate, rank: byHandle ? 0 : 1 });
    }
    scored.sort((a, b) => a.rank - b.rank ||
      Number(b.candidate.online) - Number(a.candidate.online) ||
      String(a.candidate.name).localeCompare(String(b.candidate.name)));
    return scored.slice(0, limit).map((entry) => entry.candidate);
  }

  function findUserByPrefix(partial) {
    if (!partial) return null;
    return matchMentions(partial, 8).find((u) => u.handle !== partial.toLowerCase()) ?? null;
  }

  const mentionPicker = document.createElement("div");
  mentionPicker.id = "mention-picker";
  mentionPicker.setAttribute("role", "listbox");
  mentionPicker.setAttribute("aria-label", "people to mention");
  mentionPicker.hidden = true;
  document.body.appendChild(mentionPicker);
  const mentionInput = document.querySelector("#message-input");
  mentionInput.setAttribute("aria-autocomplete", "list");
  mentionInput.setAttribute("aria-controls", "mention-picker");
  mentionInput.setAttribute("aria-expanded", "false");
  let mentionMatches = [];
  let mentionActive = 0;

  function activeCustomStatus(custom) {
    if (!custom || (!custom.emoji && !custom.text)) return null;
    if (custom.expiresAt != null && custom.expiresAt <= Date.now()) return null;
    return custom;
  }

  function mentionRow(candidate, index) {
    const row = document.createElement("div");
    row.className = "mention-option" + (index === mentionActive ? " active" : "");
    row.id = `mention-option-${index}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(index === mentionActive));
    if (candidate.avatar) {
      const img = document.createElement("img");
      img.src = candidate.avatar;
      img.alt = "";
      img.className = "mention-avatar";
      row.appendChild(img);
    } else {
      const placeholder = document.createElement("div");
      placeholder.className = "mention-avatar mention-avatar-placeholder";
      placeholder.textContent = (candidate.name || "?")[0];
      placeholder.style.backgroundColor = `hsl(${nameHash(candidate.name || "?") % 360}, 55%, 38%)`;
      row.appendChild(placeholder);
    }
    const name = document.createElement("span");
    name.className = "mention-name";
    name.textContent = candidate.name || candidate.handle;
    row.appendChild(name);
    if (isMe(candidate.handle)) {
      const you = document.createElement("span");
      you.className = "mention-you";
      you.textContent = "(you)";
      row.appendChild(you);
    }
    const presence = candidate.online ? candidate.status || "online" : "offline";
    const dot = statusDot(presence);
    dot.title = presence === "offline" ? "Offline" : statusLabel(presence);
    row.appendChild(dot);
    const handleEl = document.createElement("span");
    handleEl.className = "mention-handle";
    handleEl.textContent = `@${candidate.handle}`;
    row.appendChild(handleEl);
    const custom = activeCustomStatus(candidate.customStatus);
    if (custom) {
      const status = document.createElement("span");
      status.className = "mention-status";
      if (custom.emoji) status.appendChild(makeReactionEmoji(custom.emoji));
      if (custom.text) status.appendChild(document.createTextNode(custom.text));
      row.appendChild(status);
    }
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("mouseenter", () => setMentionActive(index));
    row.addEventListener("click", () => insertMention(candidate));
    return row;
  }

  function renderMentionPicker() {
    mentionPicker.replaceChildren(...mentionMatches.map(mentionRow));
    mentionInput.setAttribute("aria-activedescendant", `mention-option-${mentionActive}`);
  }

  function setMentionActive(index) {
    if (index === mentionActive) return;
    mentionActive = index;
    renderMentionPicker();
    document.querySelector(`#mention-option-${index}`)?.scrollIntoView({ block: "nearest" });
  }

  function openMentionPicker(partial) {
    const matches = matchMentions(partial, 8);
    if (!matches.length) {
      closeMentionPicker();
      return;
    }
    const same = matches.length === mentionMatches.length && matches.every((m, i) => m.handle === mentionMatches[i]?.handle);
    if (!same) mentionActive = 0;
    mentionMatches = matches;
    renderMentionPicker();
    mentionPicker.hidden = false;
    mentionInput.setAttribute("aria-expanded", "true");
  }

  function closeMentionPicker() {
    if (mentionPicker.hidden) return;
    mentionPicker.hidden = true;
    mentionMatches = [];
    mentionActive = 0;
    mentionInput.setAttribute("aria-expanded", "false");
    mentionInput.removeAttribute("aria-activedescendant");
  }

  function insertMention(candidate) {
    const cursor = mentionInput.selectionStart;
    const before = mentionInput.value.slice(0, cursor);
    const match = before.match(/@([a-zA-Z0-9_-]*)$/);
    if (!match) return closeMentionPicker();
    const start = cursor - match[1].length;
    const after = mentionInput.value.slice(cursor).replace(/^[a-zA-Z0-9_-]*\s?/, "");
    const inserted = `${candidate.handle} `;
    mentionInput.value = mentionInput.value.slice(0, start) + inserted + after;
    const caret = start + inserted.length;
    mentionInput.setSelectionRange(caret, caret);
    closeMentionPicker();
    mentionInput.focus();
    mentionInput.dispatchEvent(new Event("input", { bubbles: true }));
  }

  mentionInput.addEventListener("keydown", (event) => {
    if (mentionPicker.hidden || !mentionMatches.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopImmediatePropagation();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setMentionActive((mentionActive + step + mentionMatches.length) % mentionMatches.length);
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      insertMention(mentionMatches[mentionActive]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMentionPicker();
    }
  }, true);

  mentionInput.addEventListener("blur", closeMentionPicker);

  function makeUserlistEntry(u) {
    const div = document.createElement("div");
    div.className = "ul-entry" + (u.online ? "" : " ul-offline");

    if (u.blockedByMe) {
      div.appendChild(makeBlockedAvatar("ul-avatar"));
      const name = document.createElement("span");
      name.className = "ul-name blocked-name";
      name.textContent = "blocked";
      div.appendChild(name);
      div.addEventListener("click", event => { event.stopPropagation(); closeDrawers(); openProfileCard(u.handle || u.username, event.currentTarget); });
      return div;
    }

    applyNameplate(div, u.nameplate);

    // avatar with status dot overlay
    const avWrap = document.createElement("div");
    avWrap.className = "ul-avatar-wrap";
    if (u.avatar) {
      const img = document.createElement("img");
      img.src = u.avatar;
      img.className = "ul-avatar";
      avWrap.appendChild(img);
    } else {
      const pl = document.createElement("div");
      pl.className = "ul-avatar ul-avatar-placeholder";
      pl.textContent = (u.username || "?")[0];
      pl.style.backgroundColor = `hsl(${nameHash(u.username) % 360}, 55%, 38%)`;
      avWrap.appendChild(pl);
    }
    window.applyAvatarRing(avWrap.firstChild, u.avatarRing);
    const dot = document.createElement("span");
    dot.className = `ul-status-dot ${u.online ? u.status || "online" : "offline"}`;
    avWrap.appendChild(dot);
    div.appendChild(avWrap);

    // name + badges
    const info = document.createElement("div");
    info.className = "ul-info";
    const nameEl = document.createElement("span");
    nameEl.className = "ul-name";
    applyFlagColor(nameEl, nameColorFor(u.color, u.username, u.handle));
    nameEl.textContent = u.username;
    info.appendChild(nameEl);
    if (u.isOwner)
      info.appendChild(
        makeBadge(
          "https://cdn.chattm.app/verified_owner.png",
          11,
          "this user is verified to be the owner of chat™",
        ),
      );
    else if (u.redVerified) info.appendChild(makeRedCheckBadge(11));
    else if (u.verified)
      info.appendChild(
        makeBadge(
          "https://cdn.chattm.app/verified.png",
          11,
          "this user has been verified",
        ),
      );
    const text = document.createElement("div");
    text.className = "ul-text";
    text.appendChild(info);
    const custom = u.customStatus;
    if (custom && (custom.emoji || custom.text)) {
      const line = document.createElement("div");
      line.className = "ul-custom-status";
      if (custom.emoji) line.appendChild(makeReactionEmoji(custom.emoji));
      if (custom.text) {
        const statusText = document.createElement("span");
        statusText.className = "ul-custom-status-text";
        statusText.textContent = custom.text;
        line.appendChild(statusText);
      }
      line.title = [custom.emoji, custom.text].filter(Boolean).join(" ");
      text.appendChild(line);
    }
    div.appendChild(text);

    div.addEventListener("click", (e) => {
      e.stopPropagation();
      closeDrawers();
      openProfileCard(u.handle || u.username, e.currentTarget);
    });
    return div;
  }

  let cachedAdminUsersWithEmails = [];

  socket.on("adminUserlist", (users) => {
    cachedAdminUsersWithEmails = users;
  });

  const userPresence = new Map();
  const userlistToggle = document.querySelector("#userlist-toggle");
  let onlineCount = 0;
  let userlistHidden = localStorage.getItem("userlistHidden") === "1";

  function updateUserlistToggle() {
    document.documentElement.classList.toggle("userlist-hidden", userlistHidden);
    document.querySelector("#online-count").textContent = onlineCount || "";
    userlistToggle.setAttribute("aria-pressed", String(!userlistHidden));
    const label = `${userlistHidden ? "show" : "hide"} member list, ${onlineCount} online`;
    userlistToggle.setAttribute("aria-label", label);
    userlistToggle.title = label;
  }

  userlistToggle.addEventListener("click", () => {
    if (phone.matches) {
      openDrawer("right");
      return;
    }
    userlistHidden = !userlistHidden;
    if (userlistHidden) localStorage.setItem("userlistHidden", "1");
    else localStorage.removeItem("userlistHidden");
    updateUserlistToggle();
  });
  updateUserlistToggle();
  initMobileShell();
  for (const dialog of document.querySelectorAll("dialog.report-dialog")) {
    trackSheet(dialog, () => dialog.open, () => {
      if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    }, { backdrop: false });
  }

  function renderUserlist(users) {
    const ul = document.querySelector("#userlist");
    ul.innerHTML = "";

    const online = users.filter((u) => u.online);
    const offline = users.filter((u) => !u.online);
    onlineCount = online.length;
    updateUserlistToggle();

    if (online.length) {
      const header = document.createElement("div");
      header.className = "ul-section";
      header.textContent = `online - ${online.length}`;
      ul.appendChild(header);
      online.forEach((u) => ul.appendChild(makeUserlistEntry(u)));
    }

    if (offline.length) {
      const header = document.createElement("div");
      header.className = "ul-section";
      header.textContent = `offline - ${offline.length}`;
      ul.appendChild(header);
      offline.forEach((u) => ul.appendChild(makeUserlistEntry(u)));
    }
  }

  function renderPrivateMembers() {
    if (!currentPrivate) return;
    mentionCandidates = privateMembers.filter((m) => m.handle && !userPresence.get(m.handle)?.blockedByMe).map((m) => {
      const presence = userPresence.get(m.handle);
      const self = isMe(m.handle);
      return { handle: m.handle, name: m.username, avatar: m.avatar, color: m.color,
        online: self || !!presence?.online, status: self ? myStatus : presence?.status,
        customStatus: self ? myCustomStatus : presence?.customStatus ?? null };
    });
    renderUserlist(privateMembers.map((member) => {
      const self = isMe(member.handle);
      const presence = userPresence.get(member.handle);
      return {
        username: member.username,
        handle: member.handle,
        avatar: member.avatar,
        color: member.color,
        online: self || !!presence?.online,
        status: self ? myStatus : presence?.status,
        nameplate: self ? myNameplate : presence?.nameplate,
        avatarRing: self ? myAvatarRing : member.avatarRing,
        blockedByMe: !!presence?.blockedByMe,
      };
    }));
  }

  socket.on("userlist", (users) => {
    userPresence.clear();
    for (const u of users) {
      if (u.handle) userPresence.set(u.handle, { online: !!u.online, status: u.status, blockedByMe: !!u.blockedByMe, customStatus: u.customStatus ?? null, nameplate: u.nameplate ?? null });
    }
    if (currentDm || currentPrivate || switchingDm) return;
    mentionCandidates = users
      .filter((u) => !u.blockedByMe && u.handle)
      .map((u) => ({ handle: u.handle, name: u.username, avatar: u.avatar, color: u.color,
        online: !!u.online, status: u.status, customStatus: u.customStatus ?? null }));
    if (!mentionPicker.hidden) mentionInput.dispatchEvent(new Event("input"));
    renderUserlist(users);
  });

  // file input stuff
  const composerMoreBtn = document.querySelector("#composer-more-btn");
  const composerMore = document.querySelector("#composer-more");

  function hideComposerMore() {
    document.documentElement.classList.remove("composer-more-open");
    composerMoreBtn.setAttribute("aria-expanded", "false");
  }

  function closeComposerMore() {
    if (!document.documentElement.classList.contains("composer-more-open")) return;
    hideComposerMore();
    popOverlay(hideComposerMore);
  }

  composerMoreBtn.addEventListener("click", () => {
    if (document.documentElement.classList.contains("composer-more-open")) {
      closeComposerMore();
      return;
    }
    closeDrawers();
    document.documentElement.classList.add("composer-more-open");
    composerMoreBtn.setAttribute("aria-expanded", "true");
    pushOverlay(hideComposerMore);
  });

  composerMore.addEventListener("click", (e) => {
    if (e.target.closest("button")) closeComposerMore();
  }, true);

  document.querySelector("#message-input").addEventListener("focus", () => {
    if (!phone.matches) return;
    closeComposerMore();
    closeDrawers();
  });

  document.querySelector("#attach-btn").addEventListener("click", () => {
    document.querySelector("#file-input").click();
  });

  document.querySelector("#file-input").addEventListener("change", () => {
    const file = document.querySelector("#file-input").files[0];
    const btn = document.querySelector("#attach-btn");
    btn.style.borderColor = file ? "var(--pink)" : "";
    btn.style.color = file ? "var(--pink)" : "";
  });

  document.querySelector("#message-input").addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (!file) continue;
        const dt = new DataTransfer();
        dt.items.add(file);
        const fileInput = document.querySelector("#file-input");
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event("change"));
        e.preventDefault();
        break;
      }
    }
  });

  // clear chat command
  socket.on("clear", () => {
    setOlderView(false);
    document.querySelector("ul").innerHTML = "";
    renderEmptyState();
  });

  // command autocomplete
  const commands = [
    "/whois [username]",
    "/setnick [oldname] [newname]",
    "/kick [username] [reason]",
    "/mute [username] [time] [reason]",
    "/unmute [username]",
    "/color [color|pride|trans|bi|lesbian|nb|gay]",
    "/colour [colour|pride|trans|bi|lesbian|nb|gay]",
    "/nick [name]",
    "/ban [username] [reason]",
    "/unban [email]",
    "/addemoji [:shortcode:] [url]",
    "/removeemoji [:shortcode:]",
    "/hide [username]",
    "/unhide [username]",
  ];

  // stores what to actually insert on Tab (may differ from displayed suggestion text)
  let suggestionInsert = null;

  function showSuggestion(displayText, insertValue, prefixImg = null) {
    const suggestion = document.querySelector("#command-suggestion");
    suggestion.innerHTML = "";
    if (prefixImg) {
      const img = document.createElement("img");
      img.src = prefixImg;
      img.className = "custom-emoji";
      img.style.marginRight = "5px";
      suggestion.appendChild(img);
    }
    suggestion.appendChild(document.createTextNode(displayText));
    suggestion.style.display = "block";
    suggestionInsert = insertValue;
  }

  function hideSuggestion() {
    const suggestion = document.querySelector("#command-suggestion");
    suggestion.style.display = "none";
    suggestion.innerHTML = "";
    suggestionInsert = null;
  }

  document.querySelector("#message-input").addEventListener("input", (e) => {
    const value = e.target.value;
    const cursor = e.target.selectionStart;

    const usernameCmdMatch = value.match(
      /^\/(kick|mute|unmute|whois|ban|hide|unhide)\s+@?([a-zA-Z0-9_-]*)$/,
    );
    if (usernameCmdMatch && !currentPrivate) {
      const [, cmd, partial] = usernameCmdMatch;
      const userMatch = findUserByPrefix(partial);
      if (userMatch) {
        const full = `/${cmd} ${userMatch.handle} `;
        showSuggestion(`${full}(${userMatch.name})`, full);
        return;
      }
    }

    const before = value.slice(0, cursor);
    const mentionMatch = before.match(/(?:^|[^a-zA-Z0-9_-])@([a-zA-Z0-9_-]*)$/);
    if (mentionMatch && !usernameCmdMatch) {
      hideSuggestion();
      openMentionPicker(mentionMatch[1]);
      return;
    }
    closeMentionPicker();

    // emoji shortcode autocomplete: match :partial before cursor
    const emojiMatch = before.match(/:([a-z0-9_-]*)$/);
    if (emojiMatch && !value.startsWith("/")) {
      const partial = emojiMatch[1].toLowerCase();
      const match = Object.keys(customEmoji).find(
        (sc) => sc.slice(1).startsWith(partial) && sc.slice(1) !== partial,
      );
      if (match) {
        const afterCursor = value.slice(cursor);
        const completed =
          value.slice(0, cursor - emojiMatch[1].length) +
          match.slice(1) +
          " " +
          afterCursor;
        showSuggestion(match + " ", completed, customEmoji[match]);
        return;
      }
    }

    if (value.startsWith("/") && !currentPrivate) {
      const match = commands.find((c) => c.startsWith(value));
      if (match && match !== value) {
        showSuggestion(match, match);
      } else {
        hideSuggestion();
      }
    } else {
      hideSuggestion();
    }
  });

  document.querySelector("#message-input").addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      const suggestion = document.querySelector("#command-suggestion");
      if (suggestion.style.display !== "none" && suggestionInsert !== null) {
        e.preventDefault();
        document.querySelector("#message-input").value = suggestionInsert;
        resizeComposer();
        hideSuggestion();
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      document.querySelector("#message-form").requestSubmit();
      return;
    }
    if (e.key === "Escape" && replyingTo) {
      cancelReply();
    }
    if (e.key === "ArrowUp" && !e.target.value && !currentDm) {
      const last = [...renderedHistory].reverse().find(canEditMessage);
      if (last) {
        e.preventDefault();
        openEditor(last.id);
      }
    }
  });

  socket.on("commandError", (msg, type) => {
    showToast(msg, type);
  });

  socket.on('showE', (msg) => {
    const e = document.querySelector("#upload-error");
    e.textContent = msg;
    e.style.display = "block";
  })

  socket.on("muted", () => { accountMuted = true; updateComposer(); });
  socket.on("unmuted", () => { accountMuted = false; updateComposer(); });
  socket.on("mutechat", () => { publicChatMuted = true; updateComposer(); });
  socket.on("unmutechat", () => { publicChatMuted = false; updateComposer(); });

  // check owner status and mute chat status on connect
  socket.on(
    "init",
    ({
      verified: verifiedBadge,
      redVerified: redBadge,
      isOwner: owner,
      role: r,
      badgeDisplay,
      chatMuted: muted,
      color,
      uMuted,
      currentChannel: ch,
    }) => {
      myVerified = !!verifiedBadge;
      myRedVerified = !!redBadge;
      myBadgeDisplay = badgeDisplay ?? null;
      accountMuted = !!uMuted;
      publicChatMuted = !!muted;
      currentDm = null;
      switchingDm = false;
      document.documentElement.classList.remove("dm-view");
      isOwner = owner;
      role = r ?? 'user';
      renderChannelHeader();
      if (ch) currentChannel = ch;
      addChannelBtn.style.display = isOwner ? "" : "none";
      renderChannels();
      updateProfileBtn();
      renderCustomStatusSettings();
      if (muted && !isOwner) {
        showStatus("chat has been muted", "pink");
        document.querySelector("#message-input").disabled = true;
        document.querySelector('#message-form button[type="submit"]').disabled =
          true;
        document.querySelector("#attach-btn").disabled = true;
      }
      if (uMuted) {
        document.querySelector("#message-input").disabled = true;
        document.querySelector('#message-form button[type="submit"]').disabled =
          true;
        showStatus(
          `you are muted${uMuted.until ? " until " + new Date(uMuted.until).toLocaleString() : ""} - ${uMuted.reason}`,
          "pink",
        );
      }
      document.querySelector("#owner-divider").style.display = "block";
      updateAdminButtons();

      renderDmList();
      if (color) {
        myColor = color;
        updateProfileBtn();
      }
    },
  );


  // modal
  function showModal({ message, withInput = false, defaultValue = "", confirmLabel = "confirm" }) {
    return new Promise((resolve) => {
      const overlay = document.querySelector("#modal-overlay");
      const msgEl = document.querySelector("#modal-message");
      const inputEl = document.querySelector("#modal-input");
      const confirmBtn = document.querySelector("#modal-confirm");
      const cancelBtn = document.querySelector("#modal-cancel");

      msgEl.textContent = message;
      confirmBtn.textContent = confirmLabel;
      inputEl.style.display = withInput ? "block" : "none";
      inputEl.value = defaultValue;
      overlay.style.display = "flex";
      if (withInput) inputEl.focus();
      else cancelBtn.focus();

      function cleanUp(result) {
        overlay.style.display = "none";
        confirmBtn.removeEventListener("click", onConfirm);
        cancelBtn.removeEventListener("click", onCancel);
        overlay.removeEventListener("keydown", onKey);
        resolve(result);
      }
      function onConfirm() {
        cleanUp(withInput ? inputEl.value : true);
      }
      function onCancel() {
        cleanUp(withInput ? null : false);
      }
      function onKey(e) {
        if (e.key === "Enter" && (withInput || e.target === confirmBtn)) {
          e.preventDefault();
          onConfirm();
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }
      confirmBtn.addEventListener("click", onConfirm);
      cancelBtn.addEventListener("click", onCancel);
      overlay.addEventListener("keydown", onKey);
    });
  }

  let activeReportTarget = null;
  function openReportForm(target) {
    const dialog = document.querySelector("#report-dialog");
    const form = document.querySelector("#report-form");
    const summary = document.querySelector("#report-target-summary");
    const title = document.querySelector("#report-dialog-title");
    form.reset();
    activeReportTarget = target.message
      ? target.message.conversationId ? { dmMessageId: target.message.id }
        : target.message.privateChannelId ? { privateMessageId: target.message.id } : { messageId: target.message.id }
      : { targetUsername: target.targetUsername };
    if (target.message) {
      const preview = target.message.text || (target.message.image ? "image message" : "message");
      title.textContent = "report message";
      const privateName = privateChannels.find(c => c.id === target.message.privateChannelId)?.name;
      const location = target.message.conversationId ? "a direct message"
        : target.message.privateChannelId ? `private channel ${privateName || ""}`.trim() : `#${target.message.channel || currentChannel}`;
      summary.textContent = `by ${target.message.username || "unknown user"} in ${location}: ${preview.slice(0, 140)}`;
    } else {
      title.textContent = "report account";
      summary.textContent = `reporting ${target.targetName ? `${target.targetName} (@${target.targetUsername})` : target.targetUsername}`;
    }
    document.querySelector("#report-privacy-note").textContent = target.message?.conversationId
      ? "moderators and admins will see this message, up to 3 messages before and after it, and their attachments."
      : target.message?.privateChannelId
        ? "moderators and admins will see this one message and the channel name, nothing else."
        : "only moderators and admins can see this report.";
    if (!dialog.open) dialog.showModal();
    document.querySelector("#report-reason").focus();
  }

  const reportDialog = document.querySelector("#report-dialog");
  document.querySelector("#report-dialog-close").addEventListener("click", () => reportDialog.close());
  document.querySelector("#report-dialog-cancel").addEventListener("click", () => reportDialog.close());
  document.querySelector("#report-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeReportTarget) return;
    const submit = document.querySelector("#report-submit");
    const payload = {
      ...activeReportTarget,
      reason: document.querySelector("#report-reason").value,
      note: document.querySelector("#report-note").value,
    };
    submit.disabled = true;
    submit.textContent = "sending…";
    try {
      const response = await fetch("/reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "could not submit report");
      reportDialog.close();
      activeReportTarget = null;
      showToast("report sent to the moderators", "success");
    } catch (error) {
      showToast(error.message || "could not submit report", "error");
    } finally {
      submit.disabled = false;
      submit.textContent = "send report";
    }
  });
  function adminPanelPath() {
    return role === "mod" ? "/admin/reports" : "/admin";
  }

  function updateAdminButtons() {
    const staff = ["mod", "admin", "owner"].includes(role);
    const isMod = role === "mod";
    const adminButton = document.querySelector("#admin-btn");
    adminButton.style.display = staff ? "" : "none";
    adminButton.innerHTML = isMod ? '<i class="ti ti-flag"></i> reports' : '<i class="ti ti-shield-lock"></i> admin';
    const shortcut = document.querySelector("#admin-shortcut");
    shortcut.hidden = !staff;
    shortcut.querySelector("i").className = `ti ${isMod ? "ti-flag" : "ti-shield-lock"}`;
    const label = `open ${isMod ? "reports" : "admin panel"}${window.DESKTOP_VERSION ? "" : " in a new tab"}`;
    shortcut.setAttribute("aria-label", label);
    shortcut.title = label;
  }

  document.querySelector("#admin-btn").addEventListener("click", () => {
    window.location.href = adminPanelPath();
  });

  document.querySelector("#admin-shortcut").addEventListener("click", () => {
    if (window.DESKTOP_VERSION) window.location.href = adminPanelPath();
    else window.open(adminPanelPath(), "_blank", "noopener");
  });
