import { isRedVerified, getRole, getColor } from "../db/index.js";
import { setUserColorEverywhere } from "../services/presence.js";

export const NAME_FLAG_COLORS = new Set([
  ...["pride", "trans", "bi", "nb", "lesbian", "gay", "progress", "pan", "ace", "aro", "aroace", "agender",
    "genderfluid", "genderqueer", "bigender", "demigirl", "demiboy", "demisexual", "intersex", "polysexual",
    "omnisexual", "abrosexual", "sapphic", "transfem", "transmasc"].map(name => `flag:${name}`),
  ...["sunset", "ocean", "aurora", "candy", "fire", "forest", "lavender", "mint", "berry", "gold", "ice",
    "neon", "rainbow"].map(name => `gradient:${name}`),
]);

export const RED_VERIFIED_COLOR = "red-verified";

export function canUseRedColor(email) {
  return isRedVerified(email) || ["admin", "owner"].includes(getRole(email));
}

export function dropRedColorIfIneligible(email) {
  if (getColor(email) === RED_VERIFIED_COLOR && !canUseRedColor(email)) setUserColorEverywhere(email, null);
}

export function normalizeNameColor(input, allowRedVerified = false) {
  if (input === null) return null;
  if (typeof input !== "string") return undefined;
  const color = input.trim().toLowerCase();
  if (color === RED_VERIFIED_COLOR) return allowRedVerified ? color : undefined;
  if (NAME_FLAG_COLORS.has(color) || /^(#[0-9a-f]{3}|#[0-9a-f]{6}|[a-z]{3,20})$/.test(color)) return color;
  return undefined;
}

export function isBlockedColor(color) {
  const lower = color.toLowerCase();
  // block near-white (unreadable on light surfaces)
  if (lower === "#e8e8e8") return true;
  // block any hex color too dark to read on #0e0e0e background
  const hex = lower.replace("#", "");
  let r, g, b;
  if (/^[0-9a-f]{3}$/.test(hex)) {
    r = parseInt(hex[0], 16) * 17;
    g = parseInt(hex[1], 16) * 17;
    b = parseInt(hex[2], 16) * 17;
  } else if (/^[0-9a-f]{6}$/.test(hex)) {
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  } else {
    return false;
  }
  return r < 55 && g < 55 && b < 55;
}
