const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function parseThemePresetIds(source) {
  const ids = new Set();
  for (const match of String(source).matchAll(/value:\s*"([^"]+)"/g)) ids.add(match[1]);
  return ids;
}

export function validateTheme(input, presetIds) {
  const theme = input && typeof input === "object" ? input : {};
  const { top, bottom, preset } = theme;
  if (preset !== undefined && preset !== null && preset !== "") {
    if (typeof preset !== "string" || !presetIds.has(preset)) throw new Error("Unknown theme preset");
    return { top: null, bottom: null, preset };
  }
  const hasTop = top !== undefined && top !== null && top !== "";
  const hasBottom = bottom !== undefined && bottom !== null && bottom !== "";
  if (!hasTop && !hasBottom) return { top: null, bottom: null, preset: null };
  if (!hasTop || !hasBottom) throw new Error("Theme needs both a top and a bottom colour");
  if (typeof top !== "string" || typeof bottom !== "string" || !HEX_COLOR.test(top) || !HEX_COLOR.test(bottom)) {
    throw new Error("Theme colours must be hex like #aabbcc");
  }
  return { top: top.toLowerCase(), bottom: bottom.toLowerCase(), preset: null };
}

export function validateProfileStyle(input, presetIds, name) {
  if (input === null || input === "") return null;
  if (typeof input !== "string") throw new Error(`Invalid ${name}`);
  if (presetIds.has(input)) return input;
  if (/^custom:#[0-9a-f]{6}:#[0-9a-f]{6}$/i.test(input)) return input.toLowerCase();
  throw new Error(`Unknown ${name}`);
}

export const BACKGROUND_DIRECTIONS = ["180deg", "135deg", "90deg", "45deg", "radial"];

export function validateCustomBackground(input) {
  const custom = input && typeof input === "object" ? input : {};
  const { colors, direction } = custom;
  if (!Array.isArray(colors) || colors.length < 1 || colors.length > 5) throw new Error("Backgrounds need 1 to 5 colours");
  if (!colors.every((color) => typeof color === "string" && HEX_COLOR.test(color))) {
    throw new Error("Background colours must be hex like #aabbcc");
  }
  if (!BACKGROUND_DIRECTIONS.includes(direction)) throw new Error("Unknown background direction");
  return { colors: colors.map((color) => color.toLowerCase()), direction };
}

export function validateBackground(input, presetIds) {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object") throw new Error("Invalid background");
  if (input.preset !== undefined) {
    if (typeof input.preset !== "string" || !presetIds.has(input.preset)) throw new Error("Unknown background preset");
    return { preset: input.preset };
  }
  return validateCustomBackground(input);
}

export function validateBackgroundStrength(input) {
  if (!Number.isInteger(input) || input < 30 || input > 95) throw new Error("Strength must be between 30 and 95");
  return input;
}

function clampFocus(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function validateFocus(x, y) {
  return { x: clampFocus(x), y: clampFocus(y) };
}

export function canViewProfile(viewerEmail, ownerEmail, hasBlock) {
  if (viewerEmail === ownerEmail) return true;
  return !(hasBlock(viewerEmail, ownerEmail) || hasBlock(ownerEmail, viewerEmail));
}

export function imageTypeOf(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mime: "image/png", ext: ".png" };
  }
  const gif = buffer.subarray(0, 6).toString("ascii");
  if (gif === "GIF87a" || gif === "GIF89a") return { mime: "image/gif", ext: ".gif" };
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF"
      && buffer.subarray(8, 12).toString("ascii") === "WEBP") return { mime: "image/webp", ext: ".webp" };
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) {
    return { mime: "image/jpeg", ext: ".jpg" };
  }
  return null;
}

export function profileUpdateRecipients(ownerEmail, viewers, { ownerInvisible, hasBlock }) {
  if (ownerInvisible) return [];
  return viewers.filter(viewer => viewer.email !== ownerEmail && canViewProfile(viewer.email, ownerEmail, hasBlock));
}

const CUSTOM_STATUS_MAX_TEXT = 100;
const CUSTOM_STATUS_MAX_AHEAD = 7 * 24 * 60 * 60 * 1000;

export function validateCustomStatus(input, { now, isValidEmoji }) {
  const status = input && typeof input === "object" ? input : {};
  const rawEmoji = status.emoji ?? "";
  const rawText = status.text ?? "";
  if (typeof rawEmoji !== "string" || typeof rawText !== "string") throw new Error("invalid custom status");
  const emoji = rawEmoji.trim();
  const text = rawText.trim();
  if (text.length > CUSTOM_STATUS_MAX_TEXT) throw new Error(`status text must be at most ${CUSTOM_STATUS_MAX_TEXT} characters`);
  if (emoji && !isValidEmoji(emoji)) throw new Error("use a single emoji or an existing :custom: emoji");
  const expiresAt = status.expiresAt ?? null;
  if (expiresAt !== null && (!Number.isInteger(expiresAt) || expiresAt <= now || expiresAt > now + CUSTOM_STATUS_MAX_AHEAD)) {
    throw new Error("a status can clear at most 7 days from now");
  }
  if (!emoji && !text) return null;
  return { emoji, text, expiresAt };
}

export function activeCustomStatus(profile, now) {
  if (!profile) return null;
  const emoji = profile.customStatusEmoji || "";
  const text = profile.customStatusText || "";
  if (!emoji && !text) return null;
  const expiresAt = profile.customStatusExpires ?? null;
  if (expiresAt !== null && expiresAt <= now) return null;
  return { emoji, text, expiresAt };
}

const PROFILE_BADGE_MAX_LABEL = 32;
export const BADGE_COLORS = new Set(["pink", "red", "orange", "yellow", "green", "teal", "blue", "purple", "gray"]);
const RESERVED_BADGE_LABELS = new Set(["verified", "redverified", "owner", "chatowner", "chattmowner", "verification", "verifiedowner"]);

function reservedBadgeKey(label) {
  return label.toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");
}

export function validateProfileBadge(input, { isValidEmoji }) {
  const badge = input && typeof input === "object" ? input : {};
  const rawLabel = badge.label ?? "";
  const rawEmoji = badge.emoji ?? "";
  const rawColor = badge.color ?? "";
  if (typeof rawLabel !== "string" || typeof rawEmoji !== "string" || typeof rawColor !== "string") throw new Error("invalid badge");
  const label = rawLabel.replace(/\s+/g, " ").trim();
  const emoji = rawEmoji.trim();
  if (!label) throw new Error("a badge needs a label");
  if (label.length > PROFILE_BADGE_MAX_LABEL) throw new Error(`badge labels must be at most ${PROFILE_BADGE_MAX_LABEL} characters`);
  if (RESERVED_BADGE_LABELS.has(reservedBadgeKey(label)) || /verif/i.test(label)) {
    throw new Error("profile badges can't be verification badges");
  }
  if (emoji && !isValidEmoji(emoji)) throw new Error("use a single emoji or an existing :custom: emoji");
  const color = rawColor.trim().toLowerCase();
  if (color && !BADGE_COLORS.has(color)) throw new Error("pick one of the badge colours");
  return { label, emoji, color };
}

export function validateBadgeOrder(ids, ownedIds) {
  if (!Array.isArray(ids) || ids.length !== ownedIds.length || !ids.every(Number.isInteger)) throw new Error("invalid badge order");
  const owned = new Set(ownedIds);
  if (new Set(ids).size !== ids.length || !ids.every(id => owned.has(id))) throw new Error("invalid badge order");
  return ids;
}
