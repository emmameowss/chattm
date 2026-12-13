import { db } from "./connection.js";
import { getUserSettings, getPreferences } from "./settings.js";

export function exportUserData(email) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const nameOf = other => one("SELECT username FROM usernames WHERE email = ?", other)?.username ?? "deleted user";
  const profile = one("SELECT * FROM profiles WHERE email = ?", email) ?? {};
  const conversations = all("SELECT * FROM dm_conversations WHERE participant_a = ? OR participant_b = ? ORDER BY created_at", email, email);
  return {
    exportedAt: new Date().toISOString(),
    account: {
      email,
      username: one("SELECT username FROM usernames WHERE email = ?", email)?.username ?? null,
      role: one("SELECT role FROM roles WHERE email = ?", email)?.role ?? "user",
      verified: !!one("SELECT 1 FROM verified_users WHERE email = ?", email),
      redVerified: !!one("SELECT 1 FROM red_verified_users WHERE email = ?", email),
      avatar: one("SELECT url FROM avatars WHERE email = ?", email)?.url ?? null,
      nameColor: one("SELECT color FROM colors WHERE email = ?", email)?.color ?? null,
      bio: profile.bio ?? "",
      pronouns: profile.pronouns ?? "",
      status: profile.status ?? "",
      lastSeen: profile.last_seen ? new Date(profile.last_seen).toISOString() : null,
      banner: {
        url: profile.banner_url ?? null,
        focusX: profile.banner_focus_x ?? null,
        focusY: profile.banner_focus_y ?? null,
      },
      theme: {
        top: profile.theme_top ?? null,
        bottom: profile.theme_bottom ?? null,
        preset: profile.theme_preset ?? null,
      },
      nameplate: profile.nameplate ?? null,
      avatarRing: profile.avatar_ring ?? null,
      customStatus: {
        emoji: profile.custom_status_emoji ?? null,
        text: profile.custom_status_text ?? null,
        expires: profile.custom_status_expires ? new Date(profile.custom_status_expires).toISOString() : null,
      },
    },
    privacy: getUserSettings(email),
    preferences: getPreferences(email),
    channelMessages: all(`SELECT id, channel, time, text, image, reply_to FROM messages
      WHERE owner_email = ? AND COALESCE(system, 0) = 0 ORDER BY time`, email).map(m => ({
      id: m.id, channel: m.channel, sentAt: new Date(m.time).toISOString(),
      text: m.text, image: m.image, replyTo: m.reply_to,
    })),
    reactions: all(`SELECT message_id, emoji, created_at FROM message_reactions WHERE email = ? ORDER BY created_at`, email)
      .map(r => ({ messageId: r.message_id, emoji: r.emoji, reactedAt: new Date(r.created_at).toISOString() })),
    directMessages: conversations.map(c => {
      const other = c.participant_a === email ? c.participant_b : c.participant_a;
      return {
        with: nameOf(other),
        startedAt: new Date(c.created_at).toISOString(),
        messages: all(`SELECT owner_email, time, payload_json FROM dm_messages
          WHERE conversation_id = ? AND deleted = 0 ORDER BY seq`, c.id).map(m => {
          const payload = JSON.parse(m.payload_json);
          return {
            from: m.owner_email === email ? "you" : nameOf(other),
            sentAt: new Date(m.time).toISOString(),
            text: payload.text ?? "",
            image: payload.image ?? null,
          };
        }),
      };
    }),
    blockedUsers: all("SELECT blocked FROM dm_blocks WHERE blocker = ?", email).map(r => nameOf(r.blocked)),
  };
}

export function deleteUserData(email) {
  db.transaction(() => {
    db.prepare(`UPDATE messages SET username = 'deleted user', owner_email = NULL, avatar_url = NULL,
      color = NULL, is_verified = 0, is_token = 0 WHERE owner_email = ?`).run(email);
    db.prepare("UPDATE messages SET pinned_by = NULL WHERE pinned_by = ?").run(email);
    db.prepare("DELETE FROM message_edits WHERE editor_email = ?").run(email);
    for (const row of db.prepare("SELECT id, payload_json FROM dm_messages WHERE owner_email = ? AND deleted = 0").all(email)) {
      const payload = JSON.parse(row.payload_json);
      Object.assign(payload, { username: "deleted user", avatar: null, color: null,
        isToken: false, verified: false, redVerified: false });
      db.prepare("UPDATE dm_messages SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), row.id);
    }
    const pcOwner = `deleted:${randomUUID()}`;
    for (const row of db.prepare("SELECT id, payload_json FROM pc_messages WHERE owner_email = ? AND deleted = 0").all(email)) {
      const payload = JSON.parse(row.payload_json);
      if (!payload.system) {
        Object.assign(payload, { username: "deleted user", avatar: null, color: null,
          isToken: false, verified: false, redVerified: false });
      }
      db.prepare("UPDATE pc_messages SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), row.id);
    }
    db.prepare("UPDATE pc_messages SET owner_email = ? WHERE owner_email = ?").run(pcOwner, email);
    db.prepare("DELETE FROM pc_reactions WHERE email = ?").run(email);
    db.prepare("DELETE FROM pc_reads WHERE email = ?").run(email);
    for (const table of ["message_reactions", "profiles", "usernames", "handles", "handle_history", "avatars", "colors", "verified_users",
      "red_verified_users", "roles", "hidden_users", "admin_2fa_exempt", "strikes", "sessions", "user_settings",
      "verification_notifications", "dm_reads", "channel_reads", "mcp_connections"]) {
      db.prepare(`DELETE FROM ${table} WHERE email = ?`).run(email);
    }
    db.prepare("DELETE FROM dm_blocks WHERE blocker = ? OR blocked = ?").run(email, email);
  })();
}
