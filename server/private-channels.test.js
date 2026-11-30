import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createPrivateChannelStore, createPrivateChannelService } from "./private-channels.js";

process.env.DB_PATH = ":memory:";
const db = await import("./db.js");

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

function makeService({ roles = {}, banned = new Set(), blocks = new Set(), optedOut = new Set(), directory, deps = {} } = {}) {
  const database = new Database(":memory:");
  const store = createPrivateChannelStore(database);
  const sockets = new Map();
  const sessions = new Map();
  const audits = [];
  let clock = 100;
  let ids = 0;
  const emailFor = name => `${name}@x`;
  const displayNames = new Map();
  const io = { sockets: { sockets }, to: () => ({ emit() {} }) };
  const service = createPrivateChannelService({
    store,
    io,
    getSession: id => sessions.get(id) ?? null,
    sessionAllowed: () => true,
    isBanned: email => banned.has(email),
    getRole: email => roles[email] ?? "user",
    postingError: () => null,
    validateContent() {},
    consumeCooldown() {},
    checkRateLimit: () => true,
    identity: email => ({ username: displayNames.get(email) ?? email.split("@")[0], handle: email.split("@")[0], avatar: null, color: null, isToken: false, verified: false, redVerified: false }),
    getEmailByHandle: name => /^@?[a-z0-9]+$/i.test(name) ? emailFor(name.replace(/^@/, "").toLowerCase()) : null,
    ...(directory ? { searchHandles: (query, limit) => directory
      .filter(name => name.toLowerCase().startsWith(query.toLowerCase())).slice(0, limit)
      .map(name => ({ username: name, handle: name, email: emailFor(name) })) } : {}),
    hasBlock: (a, b) => blocks.has(`${a}|${b}`),
    allowsInvites: email => !optedOut.has(email),
    isValidReactionEmoji: () => true,
    maxReactions: 20,
    summarizeReactions: (reactions, viewer) => reactions.map(r => ({ emoji: r.emoji, username: r.username, me: r.email === viewer })),
    leaveChannel() {},
    stopDmTyping() {},
    audit: (email, action, channelId) => audits.push([email, action, channelId]),
    now: () => ++clock,
    newId: () => `id${++ids}`,
    ...deps,
  });
  function connect(name, { session = true } = {}) {
    const email = emailFor(name);
    const socket = {
      id: `s${sockets.size + 1}`, appSessionId: `sess-${name}-${sockets.size}`, userEmail: email,
      rooms: new Set(), emitted: [], handlers: {}, currentPrivate: null, currentDm: null,
      on(event, handler) { this.handlers[event] = handler; },
      join(room) { this.rooms.add(room); },
      leave(room) { this.rooms.delete(room); },
      emit(event, payload) { this.emitted.push([event, payload]); },
    };
    if (session) sessions.set(socket.appSessionId, { email });
    sockets.set(socket.id, socket);
    return socket;
  }
  const { actions } = service;
  const create = (name, channel = "friends") => actions.create(emailFor(name), { name: channel }).channel.id;
  function seat(channelId, inviter, name) {
    const { inviteId } = actions.invite(emailFor(inviter), { channelId, username: name });
    actions.respond(emailFor(name), { inviteId, accept: true });
  }
  const lines = channelId => store.history(channelId).filter(m => m.system).map(m => m.text);
  return { service, actions, store, emailFor, connect, create, seat, lines, audits, sessions, banned, blocks, optedOut, displayNames };
}

function failsWith(fn, statusCode, message) {
  assert.throws(fn, error => {
    assert.equal(error.statusCode, statusCode);
    if (message) assert.equal(error.message, message);
    return true;
  });
}

test("create enforces name rule and 5/20 limits", () => {
  const t = makeService({ roles: { "mod@x": "mod" } });
  failsWith(() => t.actions.create("ann@x", { name: "Bad Name!" }), 400);
  failsWith(() => t.actions.create("ann@x", { name: "x".repeat(25) }), 400);
  failsWith(() => t.actions.create("ann@x", {}), 400);
  const first = t.actions.create("ann@x", { name: "friends" }).channel;
  assert.deepEqual(first, { id: first.id, name: "friends", topic: null, rank: "creator", unread: 0 });
  assert.deepEqual(t.audits[0], ["ann@x", "private.create", first.id]);
  for (let i = 0; i < 4; i++) t.actions.create("ann@x", { name: "friends" });
  failsWith(() => t.actions.create("ann@x", { name: "friends" }), 403, "you can have up to 5 private channels");
  for (let i = 0; i < 5; i++) t.actions.create("mod@x", { name: "staff" });
  assert.equal(t.actions.create("mod@x", { name: "staff" }).channel.name, "staff");
  t.actions.destroy("ann@x", { channelId: first.id });
  assert.equal(t.actions.create("ann@x", { name: "friends" }).channel.rank, "creator");
});

test("invite requires permission", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  failsWith(() => t.actions.invite("bob@x", { channelId: id, username: "cat" }), 403);
  failsWith(() => t.actions.invite("zed@x", { channelId: id, username: "cat" }), 404);
  failsWith(() => t.actions.update("bob@x", { channelId: id, permissions: { invite: "everyone" } }), 403);
  t.actions.update("ann@x", { channelId: id, permissions: { invite: "everyone" } });
  assert.equal(t.store.getChannel(id).invitePerm, "everyone");
  const { inviteId } = t.actions.invite("bob@x", { channelId: id, username: "cat" });
  assert.equal(t.store.getInvite(inviteId).inviterEmail, "bob@x");
  assert.ok(t.lines(id).includes("bob invited cat"));
});

test("invite refuses blocks against any member, bans and opt-outs with generic reasons", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.blocks.add("bob@x|dan@x");
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "dan" }), 403, "unavailable");
  t.blocks.add("eli@x|bob@x");
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "eli" }), 403, "unavailable");
  t.banned.add("eve@x");
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "eve" }), 403, "unavailable");
  t.optedOut.add("fay@x");
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "fay" }), 403, "doesn't accept invites");
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "bob" }), 409, "already a member");
  t.actions.invite("ann@x", { channelId: id, username: "gus" });
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "gus" }), 409, "already invited");
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "no such!" }), 404);
});

test("invite resolves usernames case-insensitively", () => {
  const t = makeService();
  const id = t.create("ann");
  t.actions.invite("ann@x", { channelId: id, username: "MIA" });
  assert.ok(t.store.findInvite(id, "mia@x"));
  assert.ok(t.lines(id).includes("ann invited mia"));
});

test("invite enforces 50 seats and 10 pending per inviter", () => {
  const t = makeService();
  const id = t.create("ann");
  for (let i = 1; i <= 49; i++) t.store.addMember(id, `u${i}@x`, "member", 1);
  failsWith(() => t.actions.invite("ann@x", { channelId: id, username: "late" }), 403, "this channel is full");
  const other = t.create("bob", "other");
  for (let i = 1; i <= 10; i++) t.actions.invite("bob@x", { channelId: other, username: `p${i}` });
  failsWith(() => t.actions.invite("bob@x", { channelId: other, username: "p11" }), 403, "you have too many pending invites");
});

test("respond accept seats the invitee and posts '<user> joined'", () => {
  const t = makeService();
  const ann = t.connect("ann");
  const mia = t.connect("mia");
  const id = t.create("ann");
  const { inviteId } = t.actions.invite("ann@x", { channelId: id, username: "mia" });
  assert.deepEqual(mia.emitted.at(-1), ["pcList", { channels: [], invites: [{ id: inviteId, channelId: id, channelName: "friends", inviter: "ann" }] }]);
  failsWith(() => t.actions.respond("bob@x", { inviteId, accept: true }), 404);
  failsWith(() => t.actions.respond("mia@x", { inviteId, accept: "yes" }), 400);
  ann.emitted.length = 0;
  mia.emitted.length = 0;
  t.actions.respond("mia@x", { inviteId, accept: true });
  assert.equal(t.store.getMember(id, "mia@x").rank, "member");
  assert.equal(t.store.getInvite(inviteId), null);
  assert.ok(mia.rooms.has(`pc:${id}`));
  assert.deepEqual(t.lines(id), ["ann invited mia", "mia joined"]);
  assert.deepEqual(mia.emitted.find(([e]) => e === "pcList")[1].channels.map(c => c.id), [id]);
  assert.ok(ann.emitted.some(([e]) => e === "pcList"));
  assert.ok(ann.emitted.some(([e, p]) => e === "pcMembersChanged" && p.channelId === id));
  failsWith(() => t.actions.respond("mia@x", { inviteId, accept: true }), 404);
});

test("respond decline removes the invite without seating", () => {
  const t = makeService();
  const ann = t.connect("ann");
  const id = t.create("ann");
  const { inviteId } = t.actions.invite("ann@x", { channelId: id, username: "mia" });
  ann.emitted.length = 0;
  t.actions.respond("mia@x", { inviteId, accept: false });
  assert.equal(t.store.getMember(id, "mia@x"), null);
  assert.equal(t.store.getInvite(inviteId), null);
  assert.ok(ann.emitted.some(([e]) => e === "pcList"));
  assert.ok(ann.emitted.some(([e]) => e === "pcMembersChanged"));
});

test("accepting rechecks blocks against members who joined after the invite", () => {
  const t = makeService();
  const id = t.create("ann");
  const { inviteId } = t.actions.invite("ann@x", { channelId: id, username: "mia" });
  t.seat(id, "ann", "bob");
  t.blocks.add("bob@x|mia@x");
  failsWith(() => t.actions.respond("mia@x", { inviteId, accept: true }), 403, "unavailable");
  assert.equal(t.store.getMember(id, "mia@x"), null);
  assert.equal(t.store.getInvite(inviteId), null);
});

test("cancelInvite allows managers and the inviter only", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.seat(id, "ann", "cat");
  t.actions.update("ann@x", { channelId: id, permissions: { invite: "everyone" } });
  const { inviteId } = t.actions.invite("bob@x", { channelId: id, username: "mia" });
  failsWith(() => t.actions.cancelInvite("cat@x", { inviteId }), 403);
  failsWith(() => t.actions.cancelInvite("zed@x", { inviteId }), 404);
  t.actions.cancelInvite("bob@x", { inviteId });
  assert.equal(t.store.getInvite(inviteId), null);
  const second = t.actions.invite("bob@x", { channelId: id, username: "mia" }).inviteId;
  t.actions.cancelInvite("ann@x", { inviteId: second });
  assert.equal(t.store.getInvite(second), null);
});

test("manager cannot remove a manager; creator can after demoting", () => {
  const t = makeService();
  const id = t.create("ann");
  for (const name of ["bob", "cat", "dan"]) t.seat(id, "ann", name);
  t.actions.setManager("ann@x", { channelId: id, username: "bob", manager: true });
  t.actions.setManager("ann@x", { channelId: id, username: "cat", manager: true });
  failsWith(() => t.actions.remove("bob@x", { channelId: id, username: "cat" }), 403);
  failsWith(() => t.actions.remove("ann@x", { channelId: id, username: "cat" }), 403);
  failsWith(() => t.actions.remove("dan@x", { channelId: id, username: "bob" }), 403);
  failsWith(() => t.actions.remove("bob@x", { channelId: id, username: "ann" }), 403);
  t.actions.remove("bob@x", { channelId: id, username: "dan" });
  assert.equal(t.store.getMember(id, "dan@x"), null);
  t.actions.setManager("ann@x", { channelId: id, username: "cat", manager: false });
  t.actions.remove("ann@x", { channelId: id, username: "CAT" });
  assert.equal(t.store.getMember(id, "cat@x"), null);
  failsWith(() => t.actions.remove("ann@x", { channelId: id, username: "cat" }), 404);
  const lines = t.lines(id);
  assert.ok(lines.includes("bob is now a manager"));
  assert.ok(lines.includes("cat is no longer a manager"));
  assert.ok(lines.includes("bob removed dan"));
  assert.ok(lines.includes("ann removed cat"));
});

test("only creator can setManager and destroy", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.seat(id, "ann", "cat");
  t.actions.setManager("ann@x", { channelId: id, username: "bob", manager: true });
  failsWith(() => t.actions.setManager("bob@x", { channelId: id, username: "cat", manager: true }), 403);
  failsWith(() => t.actions.destroy("bob@x", { channelId: id }), 403);
  const bob = t.connect("bob");
  bob.join(`pc:${id}`);
  bob.currentPrivate = id;
  const { inviteId } = t.actions.invite("ann@x", { channelId: id, username: "mia" });
  const mia = t.connect("mia");
  t.actions.destroy("ann@x", { channelId: id });
  assert.equal(t.store.getChannel(id), null);
  assert.equal(t.store.getInvite(inviteId), null);
  assert.equal(bob.rooms.has(`pc:${id}`), false);
  assert.equal(bob.currentPrivate, null);
  assert.ok(bob.emitted.some(([e, p]) => e === "pcRemoved" && p.channelId === id));
  assert.deepEqual(mia.emitted.at(-1), ["pcList", { channels: [], invites: [] }]);
  assert.deepEqual(t.audits.at(-1), ["ann@x", "private.delete", id]);
});

test("creator leaving hands over to oldest manager and posts '<user> is now the creator'", () => {
  const t = makeService();
  const id = t.create("ann");
  for (const name of ["bob", "cat", "dan"]) t.seat(id, "ann", name);
  t.actions.setManager("ann@x", { channelId: id, username: "cat", manager: true });
  t.actions.setManager("ann@x", { channelId: id, username: "dan", manager: true });
  const ann = t.connect("ann");
  ann.join(`pc:${id}`);
  ann.currentPrivate = id;
  const cat = t.connect("cat");
  t.actions.leave("ann@x", { channelId: id });
  assert.equal(t.store.getChannel(id).creatorEmail, "cat@x");
  assert.equal(t.store.getMember(id, "cat@x").rank, "creator");
  assert.equal(t.store.getMember(id, "ann@x"), null);
  assert.deepEqual(t.lines(id).slice(-2), ["ann left", "cat is now the creator"]);
  assert.equal(ann.rooms.has(`pc:${id}`), false);
  assert.equal(ann.currentPrivate, null);
  assert.ok(ann.emitted.some(([e, p]) => e === "pcRemoved" && p.channelId === id));
  assert.equal(cat.emitted.filter(([e]) => e === "pcList").at(-1)[1].channels[0].rank, "creator");
  t.actions.leave("cat@x", { channelId: id });
  t.actions.leave("dan@x", { channelId: id });
  assert.equal(t.store.getChannel(id).creatorEmail, "bob@x");
  assert.ok(t.lines(id).includes("bob is now the creator"));
});

test("last member leaving deletes the channel", () => {
  const t = makeService();
  const id = t.create("ann");
  t.actions.invite("ann@x", { channelId: id, username: "mia" });
  const mia = t.connect("mia");
  t.actions.leave("ann@x", { channelId: id });
  assert.equal(t.store.getChannel(id), null);
  assert.equal(t.store.countCreated("ann@x"), 0);
  assert.deepEqual(mia.emitted.at(-1), ["pcList", { channels: [], invites: [] }]);
  failsWith(() => t.actions.leave("ann@x", { channelId: id }), 404);
});

test("inviteSearch marks unavailable users without saying why beyond the generic reasons", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.blocks.add("dan@x|bob@x");
  t.optedOut.add("fay@x");
  t.actions.invite("ann@x", { channelId: id, username: "gus" });
  const search = query => t.actions.inviteSearch("ann@x", { channelId: id, query }).results;
  assert.deepEqual(search("Dan"), [{ username: "dan", handle: "dan", available: false, reason: "unavailable" }]);
  assert.deepEqual(search("fay"), [{ username: "fay", handle: "fay", available: false, reason: "doesn't accept invites" }]);
  assert.deepEqual(search("bob"), [{ username: "bob", handle: "bob", available: false, reason: "already a member" }]);
  assert.deepEqual(search("gus"), [{ username: "gus", handle: "gus", available: false, reason: "already invited" }]);
  assert.deepEqual(search("mia"), [{ username: "mia", handle: "mia", available: true, reason: null }]);
  assert.deepEqual(search("no such!"), []);
  failsWith(() => t.actions.inviteSearch("bob@x", { channelId: id, query: "mia" }), 403);
  failsWith(() => t.actions.inviteSearch("zed@x", { channelId: id, query: "mia" }), 404);
});

test("inviteSearch matches by username prefix when searchHandles is given", () => {
  const t = makeService({ directory: ["mia", "milo", "sam"] });
  const id = t.create("ann");
  t.optedOut.add("milo@x");
  assert.deepEqual(t.actions.inviteSearch("ann@x", { channelId: id, query: "MI" }).results, [
    { username: "mia", handle: "mia", available: true, reason: null },
    { username: "milo", handle: "milo", available: false, reason: "doesn't accept invites" },
  ]);
  assert.deepEqual(t.actions.inviteSearch("ann@x", { channelId: id, query: "zz" }).results, []);
});

function outgoingInviteSetup() {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.actions.update("ann@x", { channelId: id, permissions: { invite: "everyone" } });
  const { inviteId } = t.actions.invite("bob@x", { channelId: id, username: "cat" });
  const cat = t.connect("cat");
  const ann = t.connect("ann");
  return { t, id, inviteId, cat, ann };
}

test("leaving drops the departing member's outgoing invites", () => {
  const { t, id, inviteId, cat, ann } = outgoingInviteSetup();
  t.actions.leave("bob@x", { channelId: id });
  assert.equal(t.store.getInvite(inviteId), null);
  assert.equal(t.store.pendingSentCount("bob@x"), 0);
  assert.deepEqual(cat.emitted.at(-1), ["pcList", { channels: [], invites: [] }]);
  assert.ok(ann.emitted.some(([e, p]) => e === "pcMembersChanged" && p.channelId === id));
});

test("removeEverywhere drops the banned member's outgoing invites", () => {
  const { t, id, inviteId, cat } = outgoingInviteSetup();
  t.service.removeEverywhere("bob@x");
  assert.equal(t.store.getInvite(inviteId), null);
  assert.equal(t.store.pendingSentCount("bob@x"), 0);
  assert.deepEqual(cat.emitted.at(-1), ["pcList", { channels: [], invites: [] }]);
});

test("update renames with a system line and checks topic permission", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  failsWith(() => t.actions.update("bob@x", { channelId: id, topic: "hi" }), 403);
  failsWith(() => t.actions.update("bob@x", { channelId: id, name: "renamed" }), 403);
  failsWith(() => t.actions.update("ann@x", { channelId: id, name: "Bad Name!" }), 400);
  failsWith(() => t.actions.update("ann@x", { channelId: id, topic: "x".repeat(201) }), 400);
  failsWith(() => t.actions.update("ann@x", { channelId: id, permissions: { invite: "anyone" } }), 400);
  failsWith(() => t.actions.update("ann@x", { channelId: id, permissions: { delete: "everyone" } }), 400);
  t.actions.update("ann@x", { channelId: id, name: "renamed", permissions: { topic: "everyone" } });
  t.actions.update("bob@x", { channelId: id, topic: "  hello   there " });
  const channel = t.store.getChannel(id);
  assert.equal(channel.name, "renamed");
  assert.equal(channel.topic, "hello there");
  assert.equal(channel.topicPerm, "everyone");
  assert.ok(t.lines(id).includes("ann renamed the channel to renamed"));
});

test("members lists ranks, invites and permissions for members only", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.actions.invite("ann@x", { channelId: id, username: "mia" });
  const result = t.actions.members("bob@x", { channelId: id });
  assert.deepEqual(result.members.map(m => [m.username, m.rank]), [["ann", "creator"], ["bob", "member"]]);
  assert.equal(result.members[1].promotedAt, null);
  t.actions.setManager("ann@x", { channelId: id, username: "bob", manager: true });
  assert.equal(typeof t.actions.members("bob@x", { channelId: id }).members[1].promotedAt, "number");
  assert.deepEqual(result.invites.map(i => [i.username, i.inviter]), [["mia", "ann"]]);
  assert.equal(result.rank, "member");
  assert.deepEqual(result.permissions, { invite: "managers", topic: "managers", pin: "managers" });
  failsWith(() => t.actions.members("zed@x", { channelId: id }), 404);
});

test("emitMember skips revoked sessions and non-members", () => {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  const live = t.connect("bob");
  const revoked = t.connect("bob", { session: false });
  const outsider = t.connect("zed");
  t.banned.add("cat@x");
  const banned = t.connect("cat");
  t.service.emitMember("bob@x", "ping", {}, id);
  t.service.emitMember("zed@x", "ping", {}, id);
  t.service.emitMember("cat@x", "ping", {});
  assert.equal(live.emitted.length, 1);
  assert.equal(revoked.emitted.length, 0);
  assert.equal(outsider.emitted.length, 0);
  assert.equal(banned.emitted.length, 0);
  t.service.emitMember("zed@x", "ping", {});
  assert.equal(outsider.emitted.length, 1);
});

test("removeEverywhere departs every channel and drops pending invites", () => {
  const t = makeService();
  const one = t.create("ann");
  const two = t.create("bob", "two");
  t.seat(one, "ann", "bob");
  const three = t.create("cat", "three");
  const { inviteId } = t.actions.invite("cat@x", { channelId: three, username: "bob" });
  t.service.removeEverywhere("bob@x");
  assert.equal(t.store.getMember(one, "bob@x"), null);
  assert.equal(t.store.getChannel(two), null);
  assert.equal(t.store.getInvite(inviteId), null);
  assert.ok(t.lines(one).includes("bob left"));
});

test("allowChannelInvites defaults on and round trips", () => {
  assert.equal(db.getUserSettings("invites@x").allowChannelInvites, true);
  db.setUserSettings("invites@x", { allowChannelInvites: false });
  assert.equal(db.getUserSettings("invites@x").allowChannelInvites, false);
  db.setUserSettings("invites@x", { dmPrivacy: "nobody" });
  assert.equal(db.getUserSettings("invites@x").allowChannelInvites, false);
  assert.equal(db.getUserSettings("invites@x").dmPrivacy, "nobody");
});

function chat() {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.seat(id, "ann", "cat");
  return { t, id };
}
const events = (socket, name) => socket.emitted.filter(([event]) => event === name).map(([, payload]) => payload);

test("send applies postingError, validateContent and cooldown", () => {
  const cooled = [];
  const t = makeService({ deps: {
    postingError: (email, role) => email === "bob@x" && role === "user" ? "chat is currently muted" : null,
    validateContent(text) { if (text.includes("evil.example")) throw Object.assign(new Error("media links from unapproved sites aren't allowed"), { statusCode: 400 }); },
    consumeCooldown(email) {
      if (cooled.includes(email)) throw Object.assign(new Error("slow down"), { statusCode: 429 });
      cooled.push(email);
    },
  } });
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  failsWith(() => t.actions.send("bob@x", { channelId: id, text: "hi" }), 403, "chat is currently muted");
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "see evil.example" }), 400, "media links from unapproved sites aren't allowed");
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "   " }), 400, "message is empty");
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "/ban bob" }), 400);
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: 5 }), 400);
  failsWith(() => t.actions.send("zed@x", { channelId: id, text: "hi" }), 404);
  assert.deepEqual(cooled, []);
  const { messageId } = t.actions.send("ann@x", { channelId: id, text: "hi" }, { via: "mcp" });
  const stored = t.store.getMessage(messageId);
  assert.equal(stored.text, "hi");
  assert.equal(stored.via, "mcp");
  assert.equal(stored.username, "ann");
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "again" }), 429, "slow down");
});

test("send rejects replyTo from another channel", () => {
  const { t, id } = chat();
  const other = t.create("ann", "other");
  const { messageId: elsewhere } = t.actions.send("ann@x", { channelId: other, text: "there" });
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "re", replyTo: elsewhere }), 400, "reply must be in this channel");
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "re", replyTo: "missing" }), 400, "reply must be in this channel");
  failsWith(() => t.actions.send("ann@x", { channelId: id, text: "re", replyTo: 7 }), 400);
  const { messageId: here } = t.actions.send("bob@x", { channelId: id, text: "here" });
  const bob = t.connect("bob");
  t.actions.send("cat@x", { channelId: id, text: "re", replyTo: here });
  const [message] = events(bob, "pcMessage");
  assert.equal(message.replyTo.id, here);
  assert.equal(message.replyTo.username, "bob");
  assert.equal(message.replyTo.text, "here");
  assert.equal(message.replyTo.deleted, false);
});

test("react/edit/pin/delete reject message ids from a channel the actor is not in", () => {
  const { t, id } = chat();
  const theirs = t.create("zed", "theirs");
  const { messageId } = t.actions.send("zed@x", { channelId: theirs, text: "secret" });
  failsWith(() => t.actions.react("ann@x", { messageId, emoji: "👍" }), 404, "message not found");
  failsWith(() => t.actions.edit("ann@x", { messageId, text: "x" }), 404, "message not found");
  failsWith(() => t.actions.pin("ann@x", { messageId, pinned: true }), 404, "message not found");
  failsWith(() => t.actions.del("ann@x", { messageId }), 404, "message not found");
  assert.equal(t.store.getMessage(messageId).text, "secret");
  assert.equal(t.store.reactions(messageId).length, 0);
  const system = t.store.history(id).find(m => m.system).id;
  failsWith(() => t.actions.react("ann@x", { messageId: system, emoji: "👍" }), 404);
  failsWith(() => t.actions.pin("ann@x", { messageId: system, pinned: true }), 404);
  failsWith(() => t.actions.del("ann@x", { messageId: system }), 404);
  const { messageId: gone } = t.actions.send("ann@x", { channelId: id, text: "bye" });
  t.actions.del("ann@x", { messageId: gone });
  failsWith(() => t.actions.react("ann@x", { messageId: gone, emoji: "👍" }), 404);
  failsWith(() => t.actions.edit("ann@x", { messageId: gone, text: "x" }), 404);
  failsWith(() => t.actions.react("ann@x", { messageId: 9, emoji: "👍" }), 404);
});

test("edit changes own messages only and broadcasts pcMessageEdited", () => {
  const { t, id } = chat();
  const { messageId } = t.actions.send("bob@x", { channelId: id, text: "helo" });
  failsWith(() => t.actions.edit("ann@x", { messageId, text: "nope" }), 403);
  failsWith(() => t.actions.edit("bob@x", { messageId, text: "  " }), 400);
  const cat = t.connect("cat");
  t.actions.edit("bob@x", { messageId, text: "hello" });
  assert.equal(t.store.getMessage(messageId).text, "hello");
  const [edited] = events(cat, "pcMessageEdited");
  assert.deepEqual(edited, { privateChannelId: id, messageId, text: "hello", editedAt: t.store.getMessage(messageId).editedAt });
});

test("manager can delete others' messages, member cannot", () => {
  const { t, id } = chat();
  t.actions.setManager("ann@x", { channelId: id, username: "cat", manager: true });
  const first = t.actions.send("bob@x", { channelId: id, text: "one" }).messageId;
  const second = t.actions.send("ann@x", { channelId: id, text: "two" }).messageId;
  failsWith(() => t.actions.del("bob@x", { messageId: second }), 403);
  const bob = t.connect("bob");
  t.actions.del("cat@x", { messageId: first });
  assert.equal(t.store.getMessage(first), null);
  assert.deepEqual(events(bob, "pcMessageDeleted"), [{ privateChannelId: id, messageId: first }]);
  t.actions.del("ann@x", { messageId: second });
  assert.equal(t.store.getMessage(second), null);
  const third = t.actions.send("bob@x", { channelId: id, text: "three" }).messageId;
  t.actions.del("bob@x", { messageId: third });
  assert.equal(t.store.getMessage(third), null);
});

test("pin requires pin_perm", () => {
  const { t, id } = chat();
  const { messageId } = t.actions.send("bob@x", { channelId: id, text: "pin me" });
  failsWith(() => t.actions.pin("bob@x", { messageId, pinned: true }), 403);
  failsWith(() => t.actions.pin("ann@x", { messageId, pinned: "yes" }), 400);
  const cat = t.connect("cat");
  t.actions.pin("ann@x", { messageId, pinned: true });
  assert.deepEqual(t.store.pinned(id).map(m => m.id), [messageId]);
  const [pins] = events(cat, "pcPins");
  assert.equal(pins.privateChannelId, id);
  assert.deepEqual(pins.pins.map(m => [m.id, m.pinned]), [[messageId, true]]);
  t.actions.update("ann@x", { channelId: id, permissions: { pin: "everyone" } });
  t.actions.pin("bob@x", { messageId, pinned: false });
  assert.equal(t.store.pinned(id).length, 0);
});

test("react toggles, checks emoji and limits, and broadcasts per-viewer summaries", () => {
  const { t, id } = chat();
  const { messageId } = t.actions.send("bob@x", { channelId: id, text: "react" });
  const cat = t.connect("cat");
  t.actions.react("ann@x", { messageId, emoji: "👍" });
  assert.deepEqual(t.store.reactions(messageId), [{ email: "ann@x", emoji: "👍" }]);
  assert.deepEqual(events(cat, "pcReactions"), [{ privateChannelId: id, messageId, reactions: [{ emoji: "👍", username: "ann", me: false }] }]);
  t.actions.react("ann@x", { messageId, emoji: "👍" });
  assert.equal(t.store.reactions(messageId).length, 0);
  t.blocks.add("ann@x|bob@x");
  failsWith(() => t.actions.react("ann@x", { messageId, emoji: "👍" }), 404);
  const strict = makeService({ deps: { isValidReactionEmoji: emoji => emoji === "👍", maxReactions: 1,
    postingError: email => email === "bob@x" ? "you are muted" : null } });
  const other = strict.create("ann");
  strict.seat(other, "ann", "bob");
  const target = strict.actions.send("ann@x", { channelId: other, text: "x" }).messageId;
  failsWith(() => strict.actions.react("ann@x", { messageId: target, emoji: "nope" }), 400);
  failsWith(() => strict.actions.react("bob@x", { messageId: target, emoji: "👍" }), 403, "you are muted");
  strict.store.toggleReaction(target, "ann@x", "🔥", 5);
  failsWith(() => strict.actions.react("ann@x", { messageId: target, emoji: "👍" }), 400);
});

test("non-members and revoked sessions receive nothing", () => {
  const { t, id } = chat();
  const live = t.connect("bob");
  const revoked = t.connect("bob", { session: false });
  const outsider = t.connect("mod");
  t.actions.send("ann@x", { channelId: id, text: "hello" });
  assert.equal(events(live, "pcMessage").length, 1);
  assert.equal(revoked.emitted.length, 0);
  assert.equal(outsider.emitted.length, 0);
});

test("system lines are delivered live as pcMessage", () => {
  const { t, id } = chat();
  const bob = t.connect("bob");
  t.seat(id, "ann", "dan");
  const lines = events(bob, "pcMessage").filter(m => m.system).map(m => m.text);
  assert.deepEqual(lines, ["ann invited dan", "dan joined"]);
  const [line] = events(bob, "pcMessage");
  assert.equal(line.privateChannelId, id);
  assert.equal(line.system, true);
});

test("removed member's socket leaves room and gets pcRemoved", () => {
  const { t, id } = chat();
  const bob = t.connect("bob");
  bob.join(`pc:${id}`);
  t.actions.open(bob, "bob@x", { channelId: id });
  t.actions.remove("ann@x", { channelId: id, username: "bob" });
  assert.equal(bob.rooms.has(`pc:${id}`), false);
  assert.ok(bob.emitted.some(([e, p]) => e === "pcRemoved" && p.channelId === id));
  assert.equal(bob.currentPrivate, null);
  bob.emitted.length = 0;
  t.actions.send("ann@x", { channelId: id, text: "after" });
  assert.equal(events(bob, "pcMessage").length, 0);
});

test("mentions include only members", () => {
  const { t, id } = chat();
  const { messageId } = t.actions.send("ann@x", { channelId: id, text: "@BOB and @zed and @cat @bob" });
  assert.deepEqual(t.store.getMessage(messageId).mentions, ["bob", "cat"]);
});

test("invites accept a handle with @ in any case and members carry handles", () => {
  const { t, id } = chat();
  t.displayNames.set("dee@x", "Dee Dee");
  t.actions.invite("ann@x", { channelId: id, username: "@Dee" });
  const listed = t.actions.members("ann@x", { channelId: id });
  assert.ok(listed.members.every(m => m.handle === m.username));
  assert.deepEqual(listed.invites.map(i => [i.username, i.handle]), [["Dee Dee", "dee"]]);
});

test("messages show the author's current display name and handle", () => {
  const { t, id } = chat();
  const bob = t.connect("bob");
  t.actions.send("ann@x", { channelId: id, text: "hi" });
  t.displayNames.set("ann@x", "Annie");
  const [message] = t.service.api.history("bob@x", id).slice(-1);
  assert.equal(message.username, "Annie");
  assert.equal(message.handle, "ann");
  assert.equal(message.profileUsername, "ann");
});

test("unread increments for members not viewing and resets on open", () => {
  const { t, id } = chat();
  const bob = t.connect("bob");
  const cat = t.connect("cat");
  const ann = t.connect("ann");
  t.actions.open(cat, "cat@x", { channelId: id });
  for (const socket of [bob, cat, ann]) socket.emitted.length = 0;
  t.actions.send("ann@x", { channelId: id, text: "one" });
  t.actions.send("ann@x", { channelId: id, text: "two" });
  const unread = socket => events(socket, "pcList").at(-1)?.channels.find(c => c.id === id).unread;
  assert.equal(unread(bob), t.store.unreadCount(id, "bob@x"));
  assert.ok(unread(bob) >= 2);
  assert.equal(events(cat, "pcList").length, 0);
  assert.equal(t.store.unreadCount(id, "cat@x"), 0);
  assert.equal(events(ann, "pcList").length, 0);
  const opened = t.actions.open(bob, "bob@x", { channelId: id });
  assert.equal(t.store.unreadCount(id, "bob@x"), 0);
  assert.equal(opened.rank, "member");
  assert.equal(opened.channel.id, id);
  assert.deepEqual(opened.messages.slice(-2).map(m => m.text), ["one", "two"]);
  assert.deepEqual(opened.pins, []);
  assert.equal(unread(bob), 0);
});

test("open switches the socket away from channels and DMs", () => {
  const left = [];
  const stopped = [];
  const t = makeService({ deps: { leaveChannel: socket => left.push(socket.id), stopDmTyping: socket => stopped.push(socket.id) } });
  const id = t.create("ann");
  const ann = t.connect("ann");
  ann.currentDm = "dm1";
  failsWith(() => t.actions.open(ann, "ann@x", { channelId: "nope" }), 404);
  t.actions.open(ann, "ann@x", { channelId: id });
  assert.deepEqual(left, [ann.id]);
  assert.deepEqual(stopped, [ann.id]);
  assert.equal(ann.currentDm, null);
  assert.equal(ann.currentPrivate, id);
});

test("read marks the channel read up to the given time", () => {
  const { t, id } = chat();
  t.actions.send("ann@x", { channelId: id, text: "one" });
  const second = t.store.getMessage(t.actions.send("ann@x", { channelId: id, text: "two" }).messageId);
  t.actions.read("bob@x", { channelId: id, time: second.time - 1 });
  assert.equal(t.store.unreadCount(id, "bob@x"), 1);
  t.actions.read("bob@x", { channelId: id, time: second.time });
  assert.equal(t.store.unreadCount(id, "bob@x"), 0);
  failsWith(() => t.actions.read("bob@x", { channelId: id, time: "soon" }), 400);
  failsWith(() => t.actions.read("zed@x", { channelId: id, time: 1 }), 404);
});

test("public messages carry renderMessage fields and mask blocked authors", () => {
  const { t, id } = chat();
  t.blocks.add("cat@x|bob@x");
  const bob = t.connect("bob");
  const cat = t.connect("cat");
  t.actions.send("bob@x", { channelId: id, text: "hi", image: null });
  const [mine] = events(bob, "pcMessage");
  for (const key of ["id", "username", "text", "image", "time", "color", "avatar", "isToken", "verified", "redVerified",
    "mentions", "replyTo", "editedAt", "pinned", "reactions", "system", "via", "privateChannelId", "mine"]) {
    assert.ok(key in mine, key);
  }
  assert.equal(mine.mine, true);
  assert.equal(mine.authorBlocked, false);
  assert.equal(typeof mine.time, "number");
  const [masked] = events(cat, "pcMessage");
  assert.equal(masked.mine, false);
  assert.equal(masked.authorBlocked, true);
  assert.equal(masked.avatar, null);
  assert.equal(masked.color, null);
  assert.equal(masked.verified, false);
});

test("typing reaches only other members viewing the channel", () => {
  const { t, id } = chat();
  const ann = t.connect("ann");
  const bob = t.connect("bob");
  const cat = t.connect("cat");
  const idle = t.connect("cat");
  failsWith(() => t.actions.typing(ann, "ann@x", { channelId: id, typing: true }), 400);
  for (const socket of [ann, bob, cat]) t.actions.open(socket, socket.userEmail, { channelId: id });
  t.actions.typing(ann, "ann@x", { channelId: id, typing: true });
  assert.deepEqual(events(bob, "pcTyping"), [{ privateChannelId: id, username: "ann", typing: true }]);
  assert.equal(events(cat, "pcTyping").length, 1);
  assert.equal(events(idle, "pcTyping").length, 0);
  assert.equal(events(ann, "pcTyping").length, 0);
  t.service.clearCurrent(ann);
  assert.equal(ann.currentPrivate, null);
  assert.deepEqual(events(bob, "pcTyping").at(-1), { privateChannelId: id, username: "ann", typing: false });
});

test("joinRooms joins every channel room and sends pcList to that socket", () => {
  const { t, id } = chat();
  const other = t.create("bob", "other");
  const bob = t.connect("bob");
  const second = t.connect("bob");
  t.service.joinRooms(bob);
  assert.ok(bob.rooms.has(`pc:${id}`));
  assert.ok(bob.rooms.has(`pc:${other}`));
  assert.deepEqual(events(bob, "pcList")[0].channels.map(c => c.id).sort(), [id, other].sort());
  assert.equal(second.emitted.length, 0);
});

test("attach wraps every pc event with session, payload and rate limit checks", () => {
  const limited = [];
  let allow = true;
  const t = makeService({ deps: { checkRateLimit: (email, key, max, windowMs) => { limited.push([email, key, max, windowMs]); return allow; } } });
  const ann = t.connect("ann");
  t.service.attach(ann);
  for (const event of ["pcCreate", "pcOpen", "pcSend", "pcEdit", "pcDelete", "pcPin", "pcReact", "pcRead", "pcTyping",
    "pcInvite", "pcInviteSearch", "pcInviteCancel", "pcInviteRespond", "pcRemove", "pcSetManager", "pcUpdate", "pcLeave",
    "pcDestroy", "pcMembers"]) assert.equal(typeof ann.handlers[event], "function", event);
  const call = (event, payload) => {
    let reply;
    ann.handlers[event](payload, result => { reply = result; });
    return reply;
  };
  const created = call("pcCreate", { name: "friends" });
  assert.equal(created.success, true);
  assert.deepEqual(limited[0], ["ann@x", "pc-action", 150, 60_000]);
  const channelId = created.channel.id;
  assert.equal(call("pcOpen", { channelId }).success, true);
  assert.equal(ann.currentPrivate, channelId);
  assert.ok(call("pcSend", { channelId, text: "hi" }).messageId);
  assert.deepEqual(call("pcSend", "nope"), { success: false, error: "invalid request" });
  assert.deepEqual(call("pcInvite", { channelId, username: "ann" }), { success: false, error: "already a member" });
  assert.equal(ann.handlers.pcSend({ channelId, text: "no ack" }), undefined);
  allow = false;
  assert.deepEqual(call("pcInvite", { channelId, username: "bob" }), { success: false, error: "slow down" });
  allow = true;
  t.banned.add("ann@x");
  assert.equal(call("pcSend", { channelId, text: "hi" }).success, false);
  t.banned.delete("ann@x");
  t.sessions.delete(ann.appSessionId);
  assert.equal(call("pcSend", { channelId, text: "hi" }).success, false);
  const broken = makeService({ deps: { validateContent() { throw new Error("internal detail"); } } });
  const bob = broken.connect("bob");
  broken.service.attach(bob);
  let reply;
  const id = broken.create("bob");
  bob.handlers.pcSend({ channelId: id, text: "x" }, result => { reply = result; });
  assert.deepEqual(reply, { success: false, error: "could not complete private channel action" });
});

function typingSetup(deps) {
  const t = makeService({ deps });
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  const other = t.create("ann", "other");
  const ann = t.connect("ann");
  const bob = t.connect("bob");
  t.actions.open(ann, "ann@x", { channelId: id });
  t.actions.open(bob, "bob@x", { channelId: id });
  return { t, id, other, ann, bob };
}

test("invisible user switching channels sends no typing events", () => {
  const { t, id, other, ann, bob } = typingSetup({ invisible: email => email === "ann@x" });
  t.actions.typing(ann, "ann@x", { channelId: id, typing: true });
  t.actions.typing(ann, "ann@x", { channelId: id, typing: false });
  t.actions.open(ann, "ann@x", { channelId: other });
  t.service.clearCurrent(ann);
  assert.equal(events(bob, "pcTyping").length, 0);
});

test("user who never typed switching channels sends no typing events", () => {
  const { t, other, ann, bob } = typingSetup();
  t.actions.open(ann, "ann@x", { channelId: other });
  t.service.clearCurrent(ann);
  assert.equal(events(bob, "pcTyping").length, 0);
});

test("user who typed then switches channels sends typing false once", () => {
  const { t, id, other, ann, bob } = typingSetup();
  t.actions.typing(ann, "ann@x", { channelId: id, typing: true });
  t.actions.open(ann, "ann@x", { channelId: other });
  t.service.clearCurrent(ann);
  assert.deepEqual(events(bob, "pcTyping"), [
    { privateChannelId: id, username: "ann", typing: true },
    { privateChannelId: id, username: "ann", typing: false },
  ]);
});

function reportSetup() {
  const t = makeService();
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  t.seat(id, "ann", "cat");
  t.actions.send("ann@x", { channelId: id, text: "one" });
  const reported = t.actions.send("bob@x", { channelId: id, text: "two", image: null }).messageId;
  t.actions.send("cat@x", { channelId: id, text: "three" });
  return { t, id, reported };
}

test("reportEvidence returns only the reported message", () => {
  const { t, id, reported } = reportSetup();
  const evidence = t.service.reportEvidence({ email: "ann@x" }, reported);
  const stored = t.store.getMessage(reported);
  assert.equal(evidence.targetKey, reported);
  assert.equal(evidence.targetEmail, "bob@x");
  assert.equal(evidence.targetUsername, "bob");
  assert.deepEqual(evidence.snapshot, {
    messageId: reported, authorUsername: "bob", text: "two", image: null, time: stored.time, channelName: "friends",
  });
  assert.equal("context" in evidence.snapshot, false);
  assert.equal("channelId" in evidence.snapshot, false);
  const own = t.store.history(id).find(m => m.ownerEmail === "ann@x" && !m.system).id;
  failsWith(() => t.service.reportEvidence({ email: "ann@x" }, own), 400, "you cannot report your own message");
  const system = t.store.history(id).find(m => m.system).id;
  failsWith(() => t.service.reportEvidence({ email: "ann@x" }, system), 404, "message not found");
});

test("reportEvidence refuses non-members", () => {
  const { t, reported } = reportSetup();
  failsWith(() => t.service.reportEvidence({ email: "zed@x" }, reported), 404);
  failsWith(() => t.service.reportEvidence({ email: "ann@x" }, 5), 404);
});

test("reportEvidence refuses a session that is no longer allowed", () => {
  const t = makeService({ deps: { sessionAllowed: user => !user.revoked } });
  const id = t.create("ann");
  t.seat(id, "ann", "bob");
  const reported = t.actions.send("bob@x", { channelId: id, text: "two" }).messageId;
  failsWith(() => t.service.reportEvidence({ email: "ann@x", revoked: true }, reported), 401, "session expired");
  assert.equal(t.service.reportEvidence({ email: "ann@x" }, reported).targetKey, reported);
});

test("exportFor keeps own messages from channels the user left with a null name", () => {
  const { t, id } = reportSetup();
  t.actions.leave("bob@x", { channelId: id });
  const data = t.service.exportFor("bob@x");
  assert.deepEqual(data.privateChannels, []);
  assert.equal(data.privateMessages.length, 1);
  assert.equal(data.privateMessages[0].text, "two");
  assert.equal(data.privateMessages[0].channelName, null);
});

test("exportFor excludes other members' messages", () => {
  const { t, id } = reportSetup();
  const data = t.service.exportFor("bob@x");
  assert.deepEqual(data.privateChannels, [{ name: "friends", rank: "member" }]);
  assert.equal(data.privateMessages.length, 1);
  const [message] = data.privateMessages;
  assert.deepEqual(Object.keys(message).sort(), ["channelName", "id", "image", "sentAt", "text"]);
  assert.equal(message.text, "two");
  assert.equal(message.channelName, "friends");
  assert.equal(data.privateMessages.some(m => m.text === "one" || m.text === "three"), false);
  assert.deepEqual(t.service.exportFor("zed@x"), { privateChannels: [], privateMessages: [] });
  assert.ok(id);
});

test("reports table accepts private_message", () => {
  const insert = db.db.prepare(`INSERT INTO reports (reporter_email, target_type, target_key, reason, status, created_at, updated_at)
    VALUES ('a@x', 'private_message', 'm1', 'spam', 'open', 1, 1)`);
  assert.doesNotThrow(() => insert.run());
  assert.match(db.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'reports'").get().sql, /'dm_message', 'private_message'/);
});

test("clearCurrent and open are mutually exclusive with public and DM views", () => {
  const calls = [];
  let service;
  const t = makeService({ deps: {
    leaveChannel: socket => { calls.push("leave"); socket.currentChannel = null; service.clearCurrent(socket); },
    stopDmTyping: () => calls.push("stopDm"),
  } });
  service = t.service;
  const one = t.create("ann");
  const two = t.create("ann", "two");
  const ann = t.connect("ann");
  ann.currentChannel = "main";
  ann.currentDm = "dm1";
  t.actions.open(ann, "ann@x", { channelId: one });
  assert.deepEqual(calls, ["leave", "stopDm"]);
  assert.equal(ann.currentChannel, null);
  assert.equal(ann.currentDm, null);
  assert.equal(ann.currentPrivate, one);
  t.actions.open(ann, "ann@x", { channelId: two });
  assert.equal(ann.currentPrivate, two);
  t.service.clearCurrent(ann);
  assert.equal(ann.currentPrivate, null);
});

test("removeEverywhere runs depart for every channel", () => {
  const t = makeService();
  const owned = t.create("bob", "owned");
  t.seat(owned, "bob", "ann");
  const joined = t.create("ann", "joined");
  t.seat(joined, "ann", "bob");
  const alone = t.create("bob", "alone");
  const bob = t.connect("bob");
  t.service.joinRooms(bob);
  t.service.removeEverywhere("bob@x");
  assert.deepEqual(t.store.channelIdsOf("bob@x"), []);
  assert.equal(t.store.getChannel(alone), null);
  assert.equal(t.store.getChannel(owned).creatorEmail, "ann@x");
  assert.ok(t.lines(owned).includes("bob left"));
  assert.ok(t.lines(owned).includes("ann is now the creator"));
  assert.ok(t.lines(joined).includes("bob left"));
  assert.equal(bob.rooms.size, 0);
  assert.deepEqual(t.audits.at(-1), ["bob@x", "private.delete", alone]);
});

test("refreshOpen re-sends the open channel's history to that user's viewing sockets", () => {
  const { t, id } = chat();
  t.actions.send("bob@x", { channelId: id, text: "hello" });
  const ann = t.connect("ann");
  const idle = t.connect("ann");
  const bob = t.connect("bob");
  t.actions.open(ann, "ann@x", { channelId: id });
  t.actions.open(bob, "bob@x", { channelId: id });
  t.blocks.add("ann@x|bob@x");
  t.service.refreshOpen("ann@x");
  const [payload] = events(ann, "pcHistory");
  assert.equal(payload.privateChannelId, id);
  assert.ok(payload.messages.some(m => m.authorBlocked && m.text === "hello"));
  assert.deepEqual(payload.pins, []);
  assert.equal(events(idle, "pcHistory").length, 0);
  assert.equal(events(bob, "pcHistory").length, 0);
});

test("api lists, reads and sends for members only", () => {
  const { t, id } = chat();
  assert.deepEqual(t.service.api.list("bob@x").map(c => c.id), [id]);
  assert.deepEqual(t.service.api.list("zed@x"), []);
  const sent = t.service.api.send("bob@x", { channelId: id, text: "via mcp", replyTo: null }, { via: "mcp" });
  assert.equal(t.store.getMessage(sent.messageId).via, "mcp");
  const history = t.service.api.history("ann@x", id);
  const last = history.at(-1);
  assert.equal(last.text, "via mcp");
  assert.equal(last.via, "mcp");
  assert.equal(last.mine, false);
  failsWith(() => t.service.api.history("zed@x", id), 404, "channel not found");
  failsWith(() => t.service.api.send("zed@x", { channelId: id, text: "hi" }, { via: "mcp" }), 404, "channel not found");
});

test("searchHandles matches a case-insensitive prefix with LIKE wildcards escaped", () => {
  db.saveHandle("alpha@x", "alpha", { confirmed: 1 });
  db.saveHandle("alpine@x", "alpine", { confirmed: 1 });
  db.saveHandle("beta@x", "beta", { confirmed: 1 });
  db.saveUsername("pct@x", "al%x");
  db.saveHandle("pct@x", "pctx", { confirmed: 1 });
  db.saveHandle("under@x", "al_y", { confirmed: 1 });
  assert.deepEqual(db.searchHandles("@AL", 10).map(r => r.handle), ["al_y", "alpha", "alpine", "pctx"]);
  assert.deepEqual(db.searchHandles("al%", 10), [{ handle: "pctx", username: "al%x", email: "pct@x" }]);
  assert.deepEqual(db.searchHandles("al_", 10).map(r => r.handle), ["al_y"]);
  assert.equal(db.searchHandles("al", 2).length, 2);
});

test("deleteUserData anonymizes private channel messages and drops reactions and reads", () => {
  const { pcStore } = db;
  pcStore.createChannel({ id: "del-c1", name: "gone", creatorEmail: "keep@x", now: 1 });
  pcStore.addMember("del-c1", "leaver@x", "member", 2);
  pcStore.addMessage({ id: "del-m1", channelId: "del-c1", ownerEmail: "leaver@x", time: 3, payload: {
    username: "leaver", avatar: "https://a/x.png", color: "#ff0000", isToken: true, verified: true, redVerified: true, text: "bye" } });
  pcStore.addMessage({ id: "del-m2", channelId: "del-c1", ownerEmail: "keep@x", time: 4, payload: { username: "keep", text: "hi" } });
  pcStore.toggleReaction("del-m2", "leaver@x", "👍", 20);
  pcStore.toggleReaction("del-m2", "keep@x", "👍", 20);
  pcStore.markRead("del-c1", "leaver@x", 4);
  pcStore.removeMember("del-c1", "leaver@x");
  pcStore.markRead("del-c1", "leaver@x", 4);
  db.deleteUserData("leaver@x");
  const message = pcStore.getMessage("del-m1");
  assert.equal(message.username, "deleted user");
  assert.equal(message.avatar, null);
  assert.equal(message.color, null);
  assert.equal(message.isToken, false);
  assert.equal(message.verified, false);
  assert.equal(message.redVerified, false);
  assert.equal(message.text, "bye");
  assert.notEqual(message.ownerEmail, "leaver@x");
  assert.deepEqual(pcStore.ownMessages("leaver@x"), []);
  const count = (table, column) => db.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${column} = ?`).get("leaver@x").n;
  assert.equal(count("pc_reactions", "email"), 0);
  assert.equal(count("pc_reads", "email"), 0);
  assert.equal(count("pc_messages", "owner_email"), 0);
  assert.equal(pcStore.reactions("del-m2").length, 1);
  assert.equal(pcStore.getMessage("del-m2").username, "keep");
});
