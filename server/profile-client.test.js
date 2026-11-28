import test from "node:test";
import assert from "node:assert/strict";
import { themeBackground, themeIsLight, bannerFallback } from "../app/profile.js";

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
