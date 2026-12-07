import { db } from "./connection.js";
import { addMessage } from "./messages.js";

const stmts = {
  insertPoll: db.prepare(`INSERT INTO polls (message_id, anonymous, ends_at) VALUES (?, ?, ?)`),
  insertPollOption: db.prepare(`INSERT INTO poll_options (message_id, position, text) VALUES (?, ?, ?)`),
  getPoll: db.prepare(`SELECT message_id, anonymous, ends_at, ended_at FROM polls WHERE message_id = ?`),
  getPollOptions: db.prepare(`SELECT position, text FROM poll_options WHERE message_id = ? ORDER BY position ASC`),
  getPollVotes: db.prepare(`SELECT email, position FROM poll_votes WHERE message_id = ? ORDER BY voted_at ASC`),
  upsertPollVote: db.prepare(
    `INSERT INTO poll_votes (message_id, email, position, voted_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(message_id, email) DO UPDATE SET position = excluded.position, voted_at = excluded.voted_at`,
  ),
  deletePollVote: db.prepare(`DELETE FROM poll_votes WHERE message_id = ? AND email = ?`),
  endPoll: db.prepare(`UPDATE polls SET ended_at = ? WHERE message_id = ? AND ended_at IS NULL`),
  listOpenPolls: db.prepare(`SELECT message_id, ends_at FROM polls WHERE ended_at IS NULL`),
  deleteChannelPolls: db.prepare(`DELETE FROM polls WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`),
  deleteChannelPollOptions: db.prepare(`DELETE FROM poll_options WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`),
  deleteChannelPollVotes: db.prepare(`DELETE FROM poll_votes WHERE message_id IN (SELECT id FROM messages WHERE channel = ?)`),

  // Sessions
};

export function deleteChannelPollRows(channel) {
  stmts.deleteChannelPollVotes.run(channel);
  stmts.deleteChannelPollOptions.run(channel);
  stmts.deleteChannelPolls.run(channel);
}

export function addPollMessage(msg, poll) {
  db.transaction(() => {
    addMessage(msg);
    stmts.insertPoll.run(msg.id, poll.anonymous ? 1 : 0, poll.endsAt);
    poll.options.forEach((text, position) => stmts.insertPollOption.run(msg.id, position, text));
  })();
}

export function getPoll(messageId) {
  const row = stmts.getPoll.get(messageId);
  if (!row) return null;
  return {
    messageId: row.message_id,
    anonymous: !!row.anonymous,
    endsAt: row.ends_at,
    endedAt: row.ended_at ?? null,
    options: stmts.getPollOptions.all(messageId),
    votes: stmts.getPollVotes.all(messageId),
  };
}

export function setPollVote(messageId, email, position) {
  if (position === null) stmts.deletePollVote.run(messageId, email);
  else stmts.upsertPollVote.run(messageId, email, position, Date.now());
}

export function endPoll(messageId, time) {
  return stmts.endPoll.run(time, messageId).changes > 0;
}

export function listOpenPolls() {
  return stmts.listOpenPolls.all().map((r) => ({ messageId: r.message_id, endsAt: r.ends_at }));
}
