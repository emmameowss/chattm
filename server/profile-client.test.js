import test from "node:test";
import assert from "node:assert/strict";
import { themeBackground, themeIsLight, bannerFallback, statusExpiry, themeLuminanceAt, cssLuminance, plateTone } from "../app/profile.js";

const presets = [
  { value: "flag:trans", gradient: "linear-gradient(90deg,#55cdfc,#f7a8b8,#fff,#f7a8b8,#55cdfc)" },
  { value: "gradient:ice", gradient: "linear-gradient(90deg,#a1c4fd,#c2e9fb)" },
];

test("themeBackground builds a vertical gradient from two colours", () => {
  assert.equal(
    themeBackground({ top: "#111111", bottom: "#222222" }, presets),
    "linear-gradient(180deg, #111111, #222222)",
  );
});

test("themeBackground turns a preset vertical keeping every stop", () => {
  assert.equal(
    themeBackground({ preset: "flag:trans" }, presets),
    "linear-gradient(180deg,#55cdfc,#f7a8b8,#fff,#f7a8b8,#55cdfc)",
  );
});

test("themeBackground prefers the preset over colours", () => {
  assert.equal(
    themeBackground({ top: "#111111", bottom: "#222222", preset: "gradient:ice" }, presets),
    "linear-gradient(180deg,#a1c4fd,#c2e9fb)",
  );
});

test("themeBackground gives null without a usable theme", () => {
  assert.equal(themeBackground(null, presets), null);
  assert.equal(themeBackground({ top: null, bottom: null, preset: null }, presets), null);
  assert.equal(themeBackground({ preset: "flag:missing" }, presets), null);
});

test("themeIsLight separates light and dark themes", () => {
  assert.equal(themeIsLight({ top: "#ffffff", bottom: "#ffffff" }), true);
  assert.equal(themeIsLight({ top: "#000000", bottom: "#101010" }), false);
  assert.equal(themeIsLight(null, presets), false);
});

test("themeIsLight averages every preset stop", () => {
  assert.equal(themeIsLight({ preset: "gradient:ice" }, presets), true);
});

test("bannerFallback uses the gradient for flag colours", () => {
  assert.ok(bannerFallback("flag:trans", "x", presets).startsWith("linear-gradient(180deg"));
});

test("bannerFallback darkens a plain colour", () => {
  assert.equal(bannerFallback("#ffffff", "x", presets), "rgb(115, 115, 115)");
});

test("bannerFallback hashes the username without a colour", () => {
  assert.match(bannerFallback(null, "abc", presets), /^hsl\(-?\d+, 45%, 30%\)$/);
  assert.equal(bannerFallback("", "abc", presets), bannerFallback(undefined, "abc", presets));
});

test("statusExpiry maps clear-after choices to absolute times", () => {
  const now = new Date(2026, 10, 28, 15, 30).getTime();
  assert.equal(statusExpiry("never", now), null);
  assert.equal(statusExpiry("30m", now), now + 30 * 60 * 1000);
  assert.equal(statusExpiry("1h", now), now + 60 * 60 * 1000);
  assert.equal(statusExpiry("4h", now), now + 4 * 60 * 60 * 1000);
  assert.equal(statusExpiry("today", now), new Date(2026, 10, 29, 0, 0).getTime());
  const week = statusExpiry("week", now);
  assert.ok(week > now + 6 * 24 * 60 * 60 * 1000 && week <= now + 7 * 24 * 60 * 60 * 1000);
});

test("themeLuminanceAt interpolates down the vertical gradient", () => {
  const theme = { top: "#000000", bottom: "#ffffff" };
  assert.equal(themeLuminanceAt(theme, presets, 0), 0);
  assert.equal(themeLuminanceAt(theme, presets, 1), 1);
  assert.ok(Math.abs(themeLuminanceAt(theme, presets, 0.5) - 0.5) < 1e-9);
  assert.equal(themeLuminanceAt(null, presets, 0.5), null);
  const trans = themeLuminanceAt({ preset: "flag:trans" }, presets, 0.5);
  assert.equal(trans, 1);
});

test("cssLuminance averages every colour in a computed style value", () => {
  assert.equal(cssLuminance("rgb(255, 255, 255)"), 1);
  assert.equal(cssLuminance("rgb(0, 0, 0)"), 0);
  assert.ok(Math.abs(cssLuminance("linear-gradient(90deg, rgb(0, 0, 0), rgb(255, 255, 255))") - 0.5) < 1e-9);
  assert.equal(cssLuminance("rgba(0, 0, 0, 0) none"), null);
  assert.equal(cssLuminance("none"), null);
});

test("plateTone follows the name colour first, then the background", () => {
  assert.equal(plateTone({ backgroundLum: 0.8, nameLum: 0.7 }), "dark");
  assert.equal(plateTone({ backgroundLum: 0.05, nameLum: 0.03 }), "light");
  assert.equal(plateTone({ backgroundLum: 0.6, nameLum: 0.25 }), "light");
  assert.equal(plateTone({ backgroundLum: 0.05, nameLum: null }), "dark");
  assert.equal(plateTone({ backgroundLum: 0.6, nameLum: null }), "light");
  assert.equal(plateTone({ backgroundLum: null, nameLum: null }), null);
});
