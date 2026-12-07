import { getCustomEmoji } from "../db/index.js";

export function parseDuration(str) {
  const match = str.match(/^(\d+)(s|m|h|d)$/);
  if (!match) return null;
  const num = parseInt(match[1]);
  const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]];
  return num * unit;
}

export function isValidUsername(name) {
  return /^[a-zA-Z0-9- ]{1,20}$/.test(name) && name.trim() === name && !name.includes("  ") && name !== "pending";
}

// Clerk accounts use the raw (normalized) email as their in-app identity, so
// every command / lookup treats them identically
export function normalizeEmail(email) {
  return String(email ?? "")
    .trim()
    .toLowerCase();
}

export const MAX_REACTION_EMOJI = 20;

const UNICODE_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\u200d\ufe0f\u20e3#*0-9])+$/u;

export function isValidReactionEmoji(emoji) {
  if (typeof emoji !== "string" || !emoji || emoji.length > 32) return false;
  if (/^:[a-z0-9_]+:$/i.test(emoji)) return Object.hasOwn(getCustomEmoji(), emoji);
  return UNICODE_EMOJI.test(emoji) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(emoji);
}

const isJsonPreference = (value) => {
  if (value.length > 8000) return false;
  try {
    const parsed = JSON.parse(value);
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
};

const isFlagPreference = (value) => value === "true" || value === "false";

export const PREFERENCE_CHECKS = new Map([
  ["theme", (value) => ["dark", "light", "system"].includes(value)],
  ["accent", (value) => /^[a-z]{1,20}$/.test(value)],
  ["textSize", (value) => ["small", "default", "large"].includes(value)],
  ["density", (value) => ["grouped", "separate", "compact"].includes(value)],
  ["notificationSound", (value) => ["beep", "chime", "pop"].includes(value)],
  ["notificationVolume", (value) => /^\d{1,3}$/.test(value) && Number(value) <= 100],
  ...["clock24", "reduceMotion", "highContrast", "dataSaver", "showReactions", "tooltipsHidden", "showCharCounter", "soundMentions", "soundDms", "tabUnread"]
    .map((key) => [key, isFlagPreference]),
  ...["quietHours", "mutedChannels", "quickReactions"].map((key) => [key, isJsonPreference]),
]);
