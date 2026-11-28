import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const db = await import("./db.js");

test("setProfileBanner returns previous key", () => {
  const email = "a@example.com";
  assert.equal(db.setProfileBanner(email, { url: "https://r2/banners/a.png", key: "banners/a.png" }), null);
  assert.equal(db.setProfileBanner(email, { url: "https://r2/banners/b.png", key: "banners/b.png" }), "banners/a.png");
  const profile = db.getProfileData(email);
  assert.equal(profile.bannerUrl, "https://r2/banners/b.png");
  assert.equal(profile.bannerKey, "banners/b.png");
  assert.equal(profile.bannerFocusX, 50);
  assert.equal(profile.bannerFocusY, 50);
});

test("setProfileBannerFocus stores focus", () => {
  const email = "focus@example.com";
  db.setProfileBanner(email, { url: "https://r2/banners/a.png", key: "banners/a.png" });
  db.setProfileBannerFocus(email, 20, 80);
  const profile = db.getProfileData(email);
  assert.equal(profile.bannerFocusX, 20);
  assert.equal(profile.bannerFocusY, 80);
});

test("clearProfileBanner clears url and key", () => {
  const email = "clear@example.com";
  db.setProfileBanner(email, { url: "https://r2/banners/a.png", key: "banners/a.png" });
  assert.equal(db.clearProfileBanner(email), "banners/a.png");
  const profile = db.getProfileData(email);
  assert.equal(profile.bannerUrl, null);
  assert.equal(profile.bannerKey, null);
});

test("setProfileTheme round-trips", () => {
  const email = "theme@example.com";
  db.setProfileTheme(email, { top: "#112233", bottom: "#445566", preset: null });
  const profile = db.getProfileData(email);
  assert.equal(profile.themeTop, "#112233");
  assert.equal(profile.themeBottom, "#445566");
  assert.equal(profile.themePreset, null);
});

test("getProfileData defaults are null with focus 50", () => {
  const profile = db.getProfileData("nobody@example.com");
  assert.equal(profile.bannerUrl, null);
  assert.equal(profile.themeTop, null);
  assert.equal(profile.customStatusEmoji, null);
  assert.equal(profile.customStatusText, null);
  assert.equal(profile.customStatusExpires, null);
  assert.equal(profile.bannerFocusX, 50);
  assert.equal(profile.bannerFocusY, 50);
});

test("exportUserData includes banner and theme", () => {
  const email = "export@example.com";
  db.setProfileBanner(email, { url: "https://r2/banners/a.png", key: "banners/a.png" });
  db.setProfileTheme(email, { top: "#112233", bottom: "#445566", preset: null });
  const { account } = db.exportUserData(email);
  assert.equal(account.banner.url, "https://r2/banners/a.png");
  assert.equal(account.theme.top, "#112233");
  assert.ok("customStatus" in account);
});

test("deleteUserData removes appearance", () => {
  const email = "delete@example.com";
  db.setProfileBanner(email, { url: "https://r2/banners/a.png", key: "banners/a.png" });
  db.setProfileTheme(email, { top: "#112233", bottom: "#445566", preset: null });
  db.deleteUserData(email);
  const profile = db.getProfileData(email);
  assert.equal(profile.bannerUrl, null);
  assert.equal(profile.themeTop, null);
});

test("setCustomStatus and clearCustomStatus round-trip", () => {
  const email = "status@example.com";
  db.setCustomStatus(email, { emoji: "🎧", text: "vibing", expiresAt: 5000 });
  let profile = db.getProfileData(email);
  assert.equal(profile.customStatusEmoji, "🎧");
  assert.equal(profile.customStatusText, "vibing");
  assert.equal(profile.customStatusExpires, 5000);
  db.clearCustomStatus(email);
  profile = db.getProfileData(email);
  assert.equal(profile.customStatusEmoji, null);
  assert.equal(profile.customStatusText, null);
  assert.equal(profile.customStatusExpires, null);
});

test("clearExpiredCustomStatuses clears only expired rows", () => {
  db.setCustomStatus("expired@example.com", { emoji: "", text: "old", expiresAt: 999 });
  db.setCustomStatus("later@example.com", { emoji: "", text: "soon", expiresAt: 1001 });
  db.setCustomStatus("forever@example.com", { emoji: "", text: "always", expiresAt: null });
  const cleared = db.clearExpiredCustomStatuses(1000);
  assert.deepEqual(cleared, ["expired@example.com"]);
  assert.equal(db.getProfileData("expired@example.com").customStatusText, null);
  assert.equal(db.getProfileData("later@example.com").customStatusText, "soon");
  assert.equal(db.getProfileData("forever@example.com").customStatusText, "always");
});
