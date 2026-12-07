import { db } from "./connection.js";

export function recordMcpUse(email, clientId, clientName) {
  const now = Date.now();
  db.prepare(`INSERT INTO mcp_connections (email, client_id, client_name, first_used_at, last_used_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email, client_id) DO UPDATE SET last_used_at = excluded.last_used_at,
      client_name = COALESCE(excluded.client_name, mcp_connections.client_name)`)
    .run(email, clientId, clientName ?? null, now, now);
}

export function getMcpConnection(email, clientId) {
  return db.prepare("SELECT * FROM mcp_connections WHERE email = ? AND client_id = ?").get(email, clientId) ?? null;
}

export function listMcpConnections(email) {
  return db.prepare("SELECT client_id, client_name, first_used_at, last_used_at, revoked FROM mcp_connections WHERE email = ? ORDER BY last_used_at DESC")
    .all(email).map((row) => ({
      clientId: row.client_id,
      name: row.client_name,
      firstUsedAt: row.first_used_at,
      lastUsedAt: row.last_used_at,
      revoked: !!row.revoked,
    }));
}

export function setMcpConnectionRevoked(email, clientId, revoked) {
  return db.prepare("UPDATE mcp_connections SET revoked = ? WHERE email = ? AND client_id = ?")
    .run(revoked ? 1 : 0, email, clientId).changes > 0;
}
