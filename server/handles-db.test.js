import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const db = await import("./db.js");

test("seedHandles gives unique handles, oldest keeps the clean one, idempotent", () => {
  db.saveUsername("old@x", "Emma");
  db.saveUsername("new@x", "emma-");
  db.saveUsername("sp@x", "Cool Cat");
  db.saveUsername("tiny@x", "ab");
  assert.equal(db.seedHandles(), 4);
  assert.equal(db.getHandle("old@x"), "emma");
  assert.equal(db.getHandle("new@x"), "emma2");
  assert.equal(db.getHandle("sp@x"), "cool_cat");
  assert.equal(db.getHandle("tiny@x"), "user_ab");
  assert.equal(db.getHandleRecord("old@x").confirmed, 0);
  assert.equal(db.seedHandles(), 0);
});

test("display names may repeat", () => {
  db.saveUsername("d1@x", "Same");
  db.saveUsername("d2@x", "Same");
  assert.equal(db.getStoredUsername("d1@x"), "Same");
  assert.equal(db.getStoredUsername("d2@x"), "Same");
});

test("handle lookups are case-insensitive", () => {
  db.saveHandle("c@x", "casey", { confirmed: 1, changedAt: 1 });
  assert.equal(db.getEmailByHandle("@CASEY"), "c@x");
  assert.ok(db.isHandleTaken("Casey", "other@x"));
  assert.ok(!db.isHandleTaken("casey", "c@x"));
  assert.deepEqual(db.getHandleHolder("casey"), { email: "c@x", confirmed: 1 });
});

test("saveHandle keeps changedAt when omitted", () => {
  db.saveHandle("k@x", "keeper", { confirmed: 0, changedAt: 123 });
  db.saveHandle("k@x", "keeper", { confirmed: 1 });
  assert.deepEqual(db.getHandleRecord("k@x"), { handle: "keeper", changedAt: 123, confirmed: 1 });
});

test("ensureHandle derives once", () => {
  assert.equal(db.ensureHandle("e@x", "Casey"), "casey2");
  assert.equal(db.ensureHandle("e@x", "Other"), "casey2");
});

test("searchHandles matches handle or display name", () => {
  db.saveUsername("s@x", "Sunny Day");
  db.saveHandle("s@x", "sunbeam", { confirmed: 1 });
  assert.deepEqual(db.searchHandles("sunb", 5).map(r => r.handle), ["sunbeam"]);
  assert.deepEqual(db.searchHandles("Sunny", 5), [{ handle: "sunbeam", username: "Sunny Day", email: "s@x" }]);
});

test("messages show the sender's current display name and handle", () => {
  db.saveUsername("m@x", "Before");
  db.saveHandle("m@x", "mmmm", { confirmed: 1 });
  db.addMessage({ id: "msg1", username: "Before", text: "hi", ownerEmail: "m@x", time: new Date().toISOString(), channel: "main" });
  db.addMessage({ id: "msg2", username: "Before", text: "re", ownerEmail: "m@x", time: new Date().toISOString(), channel: "main", replyTo: "msg1" });
  db.saveUsername("m@x", "After");
  const message = db.getMessageById("msg2");
  assert.equal(message.username, "After");
  assert.equal(message.handle, "mmmm");
  assert.equal(message.replyTo.username, "After");
  assert.equal(message.replyTo.handle, "mmmm");
});

test("deleteUserData frees the handle", () => {
  db.saveHandle("gone@x", "goner", { confirmed: 1 });
  db.deleteUserData("gone@x");
  assert.equal(db.getEmailByHandle("goner"), null);
});

test("saving the same handle or a first handle records no history", () => {
  db.saveHandle("hist@x", "histone", { confirmed: 0 });
  db.saveHandle("hist@x", "histone", { confirmed: 1, source: "user" });
  assert.deepEqual(db.getHandleHistory("hist@x"), []);
});

test("handle changes are recorded with their source", () => {
  db.saveHandle("alice@x", "alpha", { confirmed: 1 });
  db.saveHandle("alice@x", "alpha2", { confirmed: 1, changedAt: 1000, source: "clerk" });
  assert.deepEqual(db.getHandleHistory("alice@x"), [{ oldHandle: "alpha", newHandle: "alpha2", changedAt: 1000, source: "clerk" }]);
});

test("getEmailByHandleAt finds who held a handle at a time", () => {
  db.saveHandle("bob@x", "alpha", { confirmed: 1, changedAt: 2000 });
  assert.equal(db.getEmailByHandleAt("alpha", 999), "alice@x");
  assert.equal(db.getEmailByHandleAt("@ALPHA", 1001), "bob@x");
  assert.equal(db.getEmailByHandleAt("nobody", 1), null);
});

test("deleteUserData removes username history", () => {
  db.deleteUserData("alice@x");
  assert.deepEqual(db.getHandleHistory("alice@x"), []);
});
