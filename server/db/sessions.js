import { db } from "./connection.js";

const stmts = {
  getSession: db.prepare(`SELECT * FROM sessions WHERE id = ?`),
  upsertSession: db.prepare(
    `INSERT OR REPLACE INTO sessions (id, email, ip, clerk_id, clerk_session_id, role, user_agent) VALUES (@id, @email, @ip, @clerk_id, @clerk_session_id, @role, @user_agent)`,
  ),
  deleteSession: db.prepare(`DELETE FROM sessions WHERE id = ?`),
  getUserAgentByClerkSession: db.prepare(
    `SELECT user_agent FROM sessions WHERE clerk_session_id = ? AND user_agent IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
  ),
  getLastIpByEmail: db.prepare(
    `SELECT ip FROM sessions WHERE email = ? AND ip IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
  ),

  // Colors
};

export function getSession(id) {
  const row = stmts.getSession.get(id);
  if (!row) return null;
  return {
    email: row.email,
    ip: row.ip,
    clerkId: row.clerk_id ?? null,
    clerkSessionId: row.clerk_session_id ?? null,
    role: row.role ?? "user",
  };
}

export function saveSession(id, data) {
  stmts.upsertSession.run({
    id,
    email: data.email,
    ip: data.ip ?? null,
    clerk_id: data.clerkId ?? null,
    clerk_session_id: data.clerkSessionId ?? null,
    role: data.role ?? "user",
    user_agent: data.userAgent ?? null,
  });
}

export function deleteSession(id) {
  stmts.deleteSession.run(id);
}

export function getUserAgentByClerkSession(clerkSessionId) {
  return stmts.getUserAgentByClerkSession.get(clerkSessionId)?.user_agent ?? null;
}

export function getLastIpByEmail(email) {
  return stmts.getLastIpByEmail.get(email)?.ip ?? null;
}

export function deleteSessionsByClerkId(clerkSessionId) {
  db.prepare('DELETE FROM sessions WHERE clerk_session_id = ?').run(clerkSessionId);
}
