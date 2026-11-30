import test from "node:test";
import assert from "node:assert/strict";
import { parseThemePresetIds, validateTheme, validateFocus, canViewProfile, imageTypeOf, profileUpdateRecipients, validateCustomStatus, activeCustomStatus, validateProfileBadge } from "./profile.js";

const ids = parseThemePresetIds('{ value: "flag:trans", x }, { value: "gradient:ice" }');

test("parseThemePresetIds collects every value", () => {
  assert.deepEqual(ids, new Set(["flag:trans", "gradient:ice"]));
});

test("validateTheme lowercases custom colours", () => {
  assert.deepEqual(validateTheme({ top: "#AABBCC", bottom: "#000000" }, ids), { top: "#aabbcc", bottom: "#000000", preset: null });
});

test("validateTheme treats null and empty as cleared", () => {
  const empty = { top: null, bottom: null, preset: null };
  assert.deepEqual(validateTheme(null, ids), empty);
  assert.deepEqual(validateTheme({}, ids), empty);
});

test("validateTheme preset wins over colours", () => {
  assert.deepEqual(validateTheme({ preset: "flag:trans", top: "#ffffff" }, ids), { top: null, bottom: null, preset: "flag:trans" });
});

test("validateTheme rejects bad input", () => {
  assert.throws(() => validateTheme({ preset: "flag:nope" }, ids));
  assert.throws(() => validateTheme({ top: "red", bottom: "#000000" }, ids));
  assert.throws(() => validateTheme({ top: "#000000" }, ids));
});

test("validateFocus rounds and clamps", () => {
  assert.deepEqual(validateFocus(-5, 140), { x: 0, y: 100 });
  assert.deepEqual(validateFocus("a", 33.6), { x: 50, y: 34 });
});

test("canViewProfile respects blocks in both directions", () => {
  const hasBlock = (a, b) => a === "owner" && b === "viewer";
  assert.equal(canViewProfile("viewer", "owner", hasBlock), false);
  assert.equal(canViewProfile("owner", "viewer", hasBlock), false);
  assert.equal(canViewProfile("owner", "owner", hasBlock), true);
  assert.equal(canViewProfile("a", "b", () => false), true);
});

test("imageTypeOf detects image headers", () => {
  const pad = Buffer.alloc(16);
  assert.equal(imageTypeOf(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pad])).mime, "image/png");
  assert.equal(imageTypeOf(Buffer.concat([Buffer.from("GIF89a"), pad])).mime, "image/gif");
  assert.equal(imageTypeOf(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), pad])).mime, "image/webp");
  assert.equal(imageTypeOf(Buffer.concat([Buffer.from([255, 216, 255]), pad])).mime, "image/jpeg");
  assert.equal(imageTypeOf(Buffer.from("hello")), null);
});

test("profileUpdateRecipients is empty for an invisible owner", () => {
  const viewers = [{ email: "a" }, { email: "b" }];
  assert.deepEqual(profileUpdateRecipients("owner", viewers, { ownerInvisible: true, hasBlock: () => false }), []);
});

test("profileUpdateRecipients skips the owner and blocked viewers in both directions", () => {
  const owner = { email: "owner" };
  const blockedByOwner = { email: "blocked" };
  const blockedOwner = { email: "blocker" };
  const unrelated = { email: "friend" };
  const hasBlock = (a, b) => (a === "owner" && b === "blocked") || (a === "blocker" && b === "owner");
  const recipients = profileUpdateRecipients("owner", [owner, blockedByOwner, blockedOwner, unrelated], { ownerInvisible: false, hasBlock });
  assert.deepEqual(recipients, [unrelated]);
});

const statusNow = 1_000_000;
const statusOpts = { now: statusNow, isValidEmoji: () => true };
const DAY = 24 * 60 * 60 * 1000;

test("validateCustomStatus rejects text over 100 characters", () => {
  assert.throws(() => validateCustomStatus({ emoji: "", text: "a".repeat(101), expiresAt: null }, statusOpts));
  assert.equal(validateCustomStatus({ emoji: "", text: "a".repeat(100), expiresAt: null }, statusOpts).text.length, 100);
});

test("validateCustomStatus returns null when emoji and text are empty", () => {
  assert.equal(validateCustomStatus({ emoji: "", text: "  " }, statusOpts), null);
});

test("validateCustomStatus rejects expiry outside the next 7 days", () => {
  assert.throws(() => validateCustomStatus({ emoji: "", text: "hi", expiresAt: statusNow + 8 * DAY }, statusOpts));
  assert.throws(() => validateCustomStatus({ emoji: "", text: "hi", expiresAt: statusNow - 1 }, statusOpts));
  assert.throws(() => validateCustomStatus({ emoji: "", text: "hi", expiresAt: statusNow + 1.5 }, statusOpts));
  assert.equal(validateCustomStatus({ emoji: "", text: "hi", expiresAt: statusNow + 7 * DAY }, statusOpts).expiresAt, statusNow + 7 * DAY);
});

test("validateCustomStatus passes a valid status through", () => {
  assert.deepEqual(validateCustomStatus({ emoji: "🎧", text: "vibing", expiresAt: null }, statusOpts), { emoji: "🎧", text: "vibing", expiresAt: null });
});

test("validateCustomStatus rejects an invalid emoji", () => {
  assert.throws(() => validateCustomStatus({ emoji: "nope", text: "hi", expiresAt: null }, { now: statusNow, isValidEmoji: () => false }));
});

test("validateCustomStatus rejects non-string fields", () => {
  assert.throws(() => validateCustomStatus({ emoji: 5, text: "hi" }, statusOpts));
  assert.throws(() => validateCustomStatus({ emoji: "", text: ["hi"] }, statusOpts));
});

test("activeCustomStatus hides expired statuses", () => {
  const profile = { customStatusEmoji: "🎧", customStatusText: "vibing", customStatusExpires: statusNow - 1 };
  assert.equal(activeCustomStatus(profile, statusNow), null);
});

test("activeCustomStatus returns a status that never expires", () => {
  const profile = { customStatusEmoji: "🎧", customStatusText: "vibing", customStatusExpires: null };
  assert.deepEqual(activeCustomStatus(profile, statusNow), { emoji: "🎧", text: "vibing", expiresAt: null });
});

test("activeCustomStatus returns null for an empty status", () => {
  assert.equal(activeCustomStatus({ customStatusEmoji: null, customStatusText: null, customStatusExpires: null }, statusNow), null);
  assert.equal(activeCustomStatus(null, statusNow), null);
});

const anyEmoji = { isValidEmoji: (emoji) => emoji === "⭐" || emoji === ":cat:" };

test("validateProfileBadge trims and collapses the label", () => {
  assert.deepEqual(validateProfileBadge({ label: "  early   supporter ", emoji: " ⭐ " }, anyEmoji), { label: "early supporter", emoji: "⭐" });
});

test("validateProfileBadge allows a badge without an emoji", () => {
  assert.deepEqual(validateProfileBadge({ label: "artist" }, anyEmoji), { label: "artist", emoji: "" });
});

test("validateProfileBadge requires a short label", () => {
  assert.throws(() => validateProfileBadge({ label: "   " }, anyEmoji), /needs a label/);
  assert.throws(() => validateProfileBadge({ label: "x".repeat(33) }, anyEmoji), /at most 32/);
});

test("validateProfileBadge rejects unknown emoji", () => {
  assert.throws(() => validateProfileBadge({ label: "artist", emoji: "nope" }, anyEmoji), /single emoji/);
});

test("validateProfileBadge refuses verification lookalikes", () => {
  for (const label of ["verified", "Red Verified", "chat™ owner", "OWNER", "v e r i f i e d", "unverified-ish"]) {
    assert.throws(() => validateProfileBadge({ label }, anyEmoji), /verification/, label);
  }
});

test("validateProfileBadge rejects non-string input", () => {
  assert.throws(() => validateProfileBadge({ label: 5 }, anyEmoji), /invalid badge/);
});
