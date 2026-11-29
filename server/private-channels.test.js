import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createPrivateChannelStore } from "./private-channels.js";

function setup() {
  const database = new Database(":memory:");
  const store = createPrivateChannelStore(database);
  return { database, store };
}

function seedMembers(s) {
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMember("c1", "b@x", "member", 2);
  s.addMember("c1", "c@x", "member", 3);
  s.setRank("c1", "c@x", "manager", 10);
  s.addMember("c1", "d@x", "member", 4);
  s.setRank("c1", "d@x", "manager", 5);
}

test("createChannel seats the creator and counts toward their limit", () => {
  const { store: s } = setup();
  const c = s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  assert.equal(c.invitePerm, "managers");
  assert.equal(c.topicPerm, "managers");
  assert.equal(c.pinPerm, "managers");
  assert.equal(c.originalCreatorEmail, "a@x");
  assert.equal(s.getMember("c1", "a@x").rank, "creator");
  assert.equal(s.countCreated("a@x"), 1);
  assert.deepEqual(s.channelIdsOf("a@x"), ["c1"]);
  assert.equal(s.getChannel("nope"), null);
});

test("updateChannel changes only the given fields", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.updateChannel("c1", { topic: "hello", invitePerm: "everyone" });
  const c = s.getChannel("c1");
  assert.equal(c.name, "friends");
  assert.equal(c.topic, "hello");
  assert.equal(c.invitePerm, "everyone");
  assert.equal(c.pinPerm, "managers");
});

test("nextCreator prefers oldest manager, then oldest member", () => {
  const { store: s } = setup();
  seedMembers(s);
  assert.equal(s.nextCreator("c1", "a@x"), "d@x");
  s.removeMember("c1", "d@x");
  s.removeMember("c1", "c@x");
  assert.equal(s.nextCreator("c1", "a@x"), "b@x");
  s.removeMember("c1", "b@x");
  assert.equal(s.nextCreator("c1", "a@x"), null);
});

test("setRank stamps promotedAt for managers and clears it for members", () => {
  const { store: s } = setup();
  seedMembers(s);
  assert.equal(s.getMember("c1", "c@x").promotedAt, 10);
  s.setRank("c1", "c@x", "member", 20);
  assert.equal(s.getMember("c1", "c@x").promotedAt, null);
});

test("listMembers orders by rank then joinedAt", () => {
  const { store: s } = setup();
  seedMembers(s);
  assert.deepEqual(s.listMembers("c1").map(m => m.email), ["a@x", "c@x", "d@x", "b@x"]);
});

test("updateChannel can hand the channel to a new creator", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMember("c1", "b@x", "member", 2);
  s.updateChannel("c1", { creatorEmail: "b@x" });
  assert.equal(s.getChannel("c1").creatorEmail, "b@x");
  assert.equal(s.countCreated("b@x"), 0);
  assert.equal(s.countCreated("a@x"), 1);
});

test("seatCount includes pending invites", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMember("c1", "b@x", "member", 2);
  s.createInvite({ id: "i1", channelId: "c1", inviteeEmail: "c@x", inviterEmail: "a@x", now: 3 });
  assert.equal(s.seatCount("c1"), 3);
  assert.equal(s.pendingSentCount("a@x"), 1);
  assert.equal(s.findInvite("c1", "c@x").id, "i1");
  assert.equal(s.getInvite("i1").inviterEmail, "a@x");
  assert.equal(s.invitesFor("c@x").length, 1);
  assert.equal(s.invitesForChannel("c1").length, 1);
  s.deleteInvite("i1");
  assert.equal(s.seatCount("c1"), 2);
  assert.equal(s.findInvite("c1", "c@x"), null);
});

test("listForMember reports rank and unread", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMember("c1", "b@x", "member", 2);
  s.addMessage({ id: "m1", channelId: "c1", ownerEmail: "a@x", time: 5, payload: { text: "hi" } });
  const [row] = s.listForMember("b@x");
  assert.equal(row.id, "c1");
  assert.equal(row.rank, "member");
  assert.equal(row.unread, 1);
  assert.equal(s.listForMember("a@x")[0].unread, 0);
});

test("unreadCount ignores own messages and respects markRead", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMember("c1", "b@x", "member", 2);
  s.addMessage({ id: "m1", channelId: "c1", ownerEmail: "b@x", time: 5, payload: { text: "one" } });
  s.addMessage({ id: "m2", channelId: "c1", ownerEmail: "a@x", time: 6, payload: { text: "two" } });
  assert.equal(s.unreadCount("c1", "a@x"), 1);
  s.markRead("c1", "a@x", 6);
  assert.equal(s.unreadCount("c1", "a@x"), 0);
});

test("removeMember clears that member's read marker", () => {
  const { database, store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMember("c1", "b@x", "member", 2);
  s.markRead("c1", "b@x", 9);
  s.removeMember("c1", "b@x");
  assert.equal(database.prepare("SELECT COUNT(*) n FROM pc_reads WHERE channel_id = 'c1'").get().n, 0);
  assert.equal(s.getMember("c1", "b@x"), null);
});

test("toggleReaction enforces distinct emoji limit", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMessage({ id: "m1", channelId: "c1", ownerEmail: "a@x", time: 5, payload: { text: "hi" } });
  assert.equal(s.toggleReaction("m1", "a@x", "a", 2), "added");
  assert.equal(s.toggleReaction("m1", "a@x", "b", 2), "added");
  assert.equal(s.toggleReaction("m1", "a@x", "c", 2), "limit");
  assert.equal(s.toggleReaction("m1", "b@x", "a", 2), "added");
  assert.equal(s.toggleReaction("m1", "a@x", "a", 2), "removed");
  assert.deepEqual(s.reactions("m1").map(r => `${r.email}:${r.emoji}`).sort(), ["a@x:b", "b@x:a"]);
});

test("messages round trip with edit, pin and history order", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  const m = s.addMessage({ id: "m1", channelId: "c1", ownerEmail: "a@x", time: 5, payload: { text: "hi", image: null } });
  assert.deepEqual(m, { text: "hi", image: null, id: "m1", channelId: "c1", ownerEmail: "a@x", time: 5, editedAt: null, pinnedAt: null });
  s.addMessage({ id: "m2", channelId: "c1", ownerEmail: "a@x", time: 3, payload: { text: "earlier" } });
  assert.deepEqual(s.history("c1").map(x => x.id), ["m2", "m1"]);
  s.editMessage("m1", "changed", 50);
  assert.equal(s.getMessage("m1").text, "changed");
  assert.equal(s.getMessage("m1").editedAt, 50);
  s.setPinned("m1", 60);
  assert.deepEqual(s.pinned("c1").map(x => x.id), ["m1"]);
  s.setPinned("m1", null);
  assert.equal(s.pinned("c1").length, 0);
  assert.deepEqual(s.ownMessages("a@x").map(x => x.id).sort(), ["m1", "m2"]);
});

test("history respects the limit and keeps the newest messages", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  for (let i = 1; i <= 5; i++) {
    s.addMessage({ id: `m${i}`, channelId: "c1", ownerEmail: "a@x", time: i, payload: { text: String(i) } });
  }
  assert.deepEqual(s.history("c1", 3).map(x => x.id), ["m3", "m4", "m5"]);
});

test("history never returns deleted messages", () => {
  const { store: s } = setup();
  s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  s.addMessage({ id: "m1", channelId: "c1", ownerEmail: "a@x", time: 5, payload: { text: "hi" } });
  s.addMessage({ id: "m2", channelId: "c1", ownerEmail: "a@x", time: 6, payload: { text: "bye" } });
  s.setPinned("m2", 7);
  s.deleteMessage("m2");
  assert.deepEqual(s.history("c1").map(x => x.id), ["m1"]);
  assert.equal(s.getMessage("m2"), null);
  assert.equal(s.pinned("c1").length, 0);
  assert.deepEqual(s.ownMessages("a@x").map(x => x.id), ["m1"]);
  assert.equal(s.unreadCount("c1", "b@x"), 1);
});

test("deleteChannel removes every row", () => {
  const { database, store: s } = setup();
  seedMembers(s);
  s.createInvite({ id: "i1", channelId: "c1", inviteeEmail: "z@x", inviterEmail: "a@x", now: 3 });
  s.addMessage({ id: "m1", channelId: "c1", ownerEmail: "a@x", time: 5, payload: { text: "hi" } });
  s.toggleReaction("m1", "b@x", "a", 2);
  s.markRead("c1", "b@x", 5);
  s.createChannel({ id: "c2", name: "other", creatorEmail: "a@x", now: 1 });
  s.deleteChannel("c1");
  const counts = (table, column) => database.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${column} = 'c1'`).get().n;
  for (const table of ["pc_channels", "pc_members", "pc_invites", "pc_messages", "pc_reads"]) {
    assert.equal(counts(table, table === "pc_channels" ? "id" : "channel_id"), 0, table);
  }
  assert.equal(database.prepare("SELECT COUNT(*) n FROM pc_reactions").get().n, 0);
  assert.equal(s.getChannel("c2").id, "c2");
});
