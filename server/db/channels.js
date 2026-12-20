import { db } from "./connection.js";
import { deleteChannelPollRows } from "./polls.js";
import { stmts as messagesStmts } from "./messages.js";

const stmts = {
  listChannels: db.prepare(
    `SELECT name, created_at, topic, posting, slowmode FROM channels ORDER BY position IS NULL, position ASC, created_at ASC`,
  ),
  getChannel: db.prepare(`SELECT name FROM channels WHERE name = ?`),
  insertChannel: db.prepare(
    `INSERT INTO channels (name, created_at, created_by) VALUES (?, ?, ?)`,
  ),
  deleteChannel: db.prepare(`DELETE FROM channels WHERE name = ?`),
  deleteChannelMessages: db.prepare(`DELETE FROM messages WHERE channel = ?`),
  setPosition: db.prepare(`UPDATE channels SET position = ? WHERE name = ?`),
};

export function listChannels() {
  return stmts.listChannels
    .all()
    .map((r) => ({
      name: r.name,
      createdAt: r.created_at,
      createdBy: r.created_by,
      topic: r.topic ?? null,
      posting: r.posting === "staff" ? "staff" : "everyone",
      slowmode: r.slowmode ?? 0,
    }));
}

export function getChannelSlowmode(name) {
  return db.prepare("SELECT slowmode FROM channels WHERE name = ?").get(name)?.slowmode ?? 0;
}

export function setChannelSlowmode(name, seconds) {
  db.prepare("UPDATE channels SET slowmode = ? WHERE name = ?").run(seconds, name);
}

export function getChannelPosting(name) {
  return db.prepare("SELECT posting FROM channels WHERE name = ?").get(name)?.posting === "staff" ? "staff" : "everyone";
}

export function setChannelPosting(name, posting) {
  db.prepare("UPDATE channels SET posting = ? WHERE name = ?").run(posting === "staff" ? "staff" : "everyone", name);
}

export function renameChannel(from, to) {
  db.transaction(() => {
    db.prepare("UPDATE channels SET name = ? WHERE name = ?").run(to, from);
    db.prepare("UPDATE messages SET channel = ? WHERE channel = ?").run(to, from);
    db.prepare("UPDATE channel_reads SET channel = ? WHERE channel = ?").run(to, from);
  })();
}

export function setChannelOrder(names) {
  db.transaction(() => {
    names.forEach((name, index) => stmts.setPosition.run(index, name));
  })();
}

export function setChannelTopic(name, topic) {
  db.prepare("UPDATE channels SET topic = ? WHERE name = ?").run(topic, name);
}

export function channelExists(name) {
  return !!stmts.getChannel.get(name);
}

export function createChannel(name, email) {
  stmts.insertChannel.run(name, Date.now(), email);
}

export function deleteChannel(name) {
  const t = db.transaction(() => {
    messagesStmts.deleteChannelReactions.run(name);
    deleteChannelPollRows(name);
    stmts.deleteChannelMessages.run(name);
    db.prepare("DELETE FROM channel_reads WHERE channel = ?").run(name);
    stmts.deleteChannel.run(name);
  });
  t();
}
