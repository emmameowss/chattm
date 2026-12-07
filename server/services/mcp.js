import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const STAFF = ["mod", "admin", "owner"];
const ADMINS = ["admin", "owner"];
const MAX_BODY = 1024 * 1024;
const SCOPES = ["profile", "email"];
const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "www-authenticate, mcp-session-id",
  "access-control-max-age": "86400",
};

function authServerFromPublishableKey(key) {
  const encoded = String(key || "").split("_").slice(2).join("_");
  if (!encoded) return null;
  const host = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "");
  return host ? `https://${host}` : null;
}

function withoutEmails(value) {
  if (Array.isArray(value)) return value.map(withoutEmails);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/email/i.test(key))
    .map(([key, inner]) => [key, withoutEmails(inner)]));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("request too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createMcpService(deps) {
  const { clerk, actions, data } = deps;
  const authServer = authServerFromPublishableKey(deps.publishableKey);
  const emailCache = new Map();
  let authServerMetadata = null;

  function origin(req) {
    if (process.env.MCP_RESOURCE_URL) return new URL(process.env.MCP_RESOURCE_URL).origin;
    return `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`;
  }

  function resourceUrl(req) {
    return process.env.MCP_RESOURCE_URL || `${origin(req)}/mcp`;
  }

  function metadataUrl(req) {
    return `${origin(req)}/.well-known/oauth-protected-resource/mcp`;
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...CORS_HEADERS, ...headers });
    res.end(JSON.stringify(body));
  }

  function rpcError(res, status, message, headers = {}) {
    send(res, status, { jsonrpc: "2.0", error: { code: -32001, message }, id: null }, headers);
  }

  function challenge(req, res, error, description) {
    const parts = [`resource_metadata="${metadataUrl(req)}"`, `scope="${SCOPES.join(" ")}"`];
    if (error) parts.push(`error="${error}"`, `error_description="${description}"`);
    rpcError(res, 401, description || "authentication required", { "www-authenticate": `Bearer ${parts.join(", ")}` });
  }

  async function emailForClerkUser(userId) {
    const cached = emailCache.get(userId);
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.email;
    const user = await clerk.users.getUser(userId);
    const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress;
    const email = primary ? primary.trim().toLowerCase() : null;
    emailCache.set(userId, { email, at: Date.now() });
    return email;
  }

  async function authenticate(req, res) {
    const header = req.headers.authorization || "";
    if (!/^Bearer\s+\S+/i.test(header)) {
      challenge(req, res);
      return null;
    }
    const resource = resourceUrl(req);
    let state;
    try {
      state = await clerk.authenticateRequest(
        new Request(resource, { headers: { authorization: header } }),
        {
          acceptsToken: "oauth_token",
          audience: resource,
          publishableKey: deps.publishableKey,
          secretKey: deps.secretKey,
        },
      );
    } catch (error) {
      console.error("mcp token verification failed:", error);
      send(res, 503, { error: "server_error" });
      return null;
    }
    if (!state.isAuthenticated) {
      challenge(req, res, "invalid_token", "the access token is invalid or expired");
      return null;
    }
    const auth = state.toAuth();
    if (!auth.userId || !auth.clientId) {
      challenge(req, res, "invalid_token", "the access token is missing required claims");
      return null;
    }
    let email;
    try {
      email = await emailForClerkUser(auth.userId);
    } catch (error) {
      console.error("mcp user lookup failed:", error);
      send(res, 503, { error: "server_error" });
      return null;
    }
    if (!email || !data.username(email)) {
      rpcError(res, 403, "sign in to chat™ on the web once before connecting an app");
      return null;
    }
    if (data.isBanned(email)) {
      rpcError(res, 403, "this account is banned from chat™");
      return null;
    }
    if (!data.settings(email).mcpEnabled) {
      rpcError(res, 403, "MCP access is off for this account. turn it on in chat™ settings → connected apps");
      return null;
    }
    if (data.connection(email, auth.clientId)?.revoked) {
      rpcError(res, 403, "this app was disconnected in chat™ settings. allow it again there to reconnect");
      return null;
    }
    return { email, clientId: auth.clientId, scopes: auth.scopes || [] };
  }

  async function handleMcp(req, res) {
    const identity = await authenticate(req, res);
    if (!identity) return;
    if (req.method !== "POST") {
      rpcError(res, 405, "this server is stateless; send JSON-RPC requests with POST", { allow: "POST, OPTIONS" });
      return;
    }
    if (!deps.checkRateLimit(identity.email, "mcp-request", 120, 60_000)) {
      rpcError(res, 429, "too many requests; slow down");
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (error) {
      send(res, error.statusCode || 400, { jsonrpc: "2.0", error: { code: -32700, message: "parse error" }, id: null });
      return;
    }
    const messages = Array.isArray(body) ? body : [body];
    const clientName = messages.find((m) => m?.method === "initialize")?.params?.clientInfo?.name;
    data.recordUse(identity.email, identity.clientId, typeof clientName === "string" ? clientName.slice(0, 80) : null);
    const context = {
      ...identity,
      role: data.role(identity.email),
      clientName: data.connection(identity.email, identity.clientId)?.client_name || null,
    };
    const server = buildServer(context);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  function result(value) {
    return { content: [{ type: "text", text: JSON.stringify(withoutEmails(value), null, 2) }] };
  }

  function buildServer(ctx) {
    const server = new McpServer(
      { name: "chattm", title: "chat™", version: "1.0.0" },
      {
        instructions: `you are acting in chat™ as ${data.username(ctx.email)} (@${data.handle(ctx.email)}). messages you send show a "sent through MCP" label. ` +
          "people are identified by username (their @handle); display names are not unique. email addresses are never shared.",
      },
    );

    const audit = (action, target, details = {}, outcome = "success") => data.audit(ctx, action, target, details, outcome);

    function tool(name, config, handler) {
      server.registerTool(name, config, async (args) => {
        try {
          return result(await handler(args || {}));
        } catch (error) {
          if (!error.expose && !error.statusCode) console.error(`mcp tool ${name} failed:`, error);
          return {
            isError: true,
            content: [{ type: "text", text: error.expose || error.statusCode ? error.message : "something went wrong; try again" }],
          };
        }
      });
    }

    const readOnly = { readOnlyHint: true, openWorldHint: false };
    const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
    const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
    const username = z.string().min(1).max(40).describe("a chat™ username (handle), with or without @");

    tool("get_my_profile", {
      title: "Get my profile",
      description: "Your chat™ display name, username, role, profile, status, name color and privacy settings.",
      annotations: readOnly,
    }, () => data.myProfile(ctx.email));

    tool("list_channels", {
      title: "List channels",
      description: "Every public channel in chat™, with its topic.",
      annotations: readOnly,
    }, () => ({ channels: data.channels() }));

    tool("read_channel", {
      title: "Read channel messages",
      description: "Recent messages in a channel, oldest first. Pass before_message_id to page further back.",
      inputSchema: {
        channel: z.string().min(1).max(40),
        limit: z.number().int().min(1).max(100).optional().describe("how many messages, default 30"),
        before_message_id: z.string().max(80).optional(),
      },
      annotations: readOnly,
    }, ({ channel, limit, before_message_id: before }) => data.readChannel(ctx.email, channel, { limit: limit ?? 30, before }));

    tool("search_messages", {
      title: "Search messages",
      description: "Find channel messages containing some text, newest first.",
      inputSchema: {
        query: z.string().min(2).max(100),
        channel: z.string().min(1).max(40).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    }, ({ query, channel, limit }) => data.search(ctx.email, query, { channel, limit: limit ?? 25 }));

    tool("list_online_users", {
      title: "List online users",
      description: "Who is online in chat™ right now, with their status.",
      annotations: readOnly,
    }, () => ({ users: data.onlineUsers(ctx.email) }));

    tool("get_user_profile", {
      title: "Get a user's profile",
      description: "Someone's public chat™ profile: pronouns, bio, status, role and badges.",
      inputSchema: { username },
      annotations: readOnly,
    }, ({ username: name }) => data.userProfile(ctx.email, name));

    tool("send_message", {
      title: "Send a channel message",
      description: "Post a message in a channel as yourself. It shows a \"sent through MCP\" label.",
      inputSchema: {
        channel: z.string().min(1).max(40),
        text: z.string().min(1).max(2000),
        reply_to_message_id: z.string().max(80).optional(),
      },
      annotations: writes,
    }, async ({ channel, text, reply_to_message_id: replyTo }) => {
      const message = await actions.postChannelMessageAs(ctx.email, { channel, text, replyTo: replyTo ?? null }, { via: "mcp" });
      return { sent: true, message_id: message.id, channel };
    });

    tool("add_reaction", {
      title: "React to a message",
      description: "Add an emoji reaction to a channel message. Use a single emoji or a :custom: emoji shortcode.",
      inputSchema: { message_id: z.string().max(80), emoji: z.string().min(1).max(32) },
      annotations: writes,
    }, ({ message_id: messageId, emoji }) => {
      actions.reactToMessage(ctx.email, ctx.role, { messageId, emoji, mode: "add" });
      return { reacted: true };
    });

    tool("remove_reaction", {
      title: "Remove a reaction",
      description: "Remove your emoji reaction from a channel message.",
      inputSchema: { message_id: z.string().max(80), emoji: z.string().min(1).max(32) },
      annotations: writes,
    }, ({ message_id: messageId, emoji }) => {
      actions.reactToMessage(ctx.email, ctx.role, { messageId, emoji, mode: "remove" });
      return { removed: true };
    });

    tool("edit_message", {
      title: "Edit a channel message",
      description: "Replace the text of one of your own channel messages. It shows an \"edited\" label.",
      inputSchema: { message_id: z.string().max(80), text: z.string().min(1).max(2000) },
      annotations: writes,
    }, ({ message_id: messageId, text }) => {
      const message = actions.editChannelMessageAs(ctx.email, messageId, text);
      return { edited: true, message_id: message.id, channel: message.channel };
    });

    tool("delete_message", {
      title: "Delete a channel message",
      description: STAFF.includes(ctx.role)
        ? "Delete a channel message. You can delete anyone's message because you are staff."
        : "Delete one of your own channel messages.",
      inputSchema: { message_id: z.string().max(80) },
      annotations: destructive,
    }, ({ message_id: messageId }) => {
      const { message, isAuthor } = actions.deleteChannelMessageAs(ctx.email, messageId);
      if (!isAuthor) audit("message.delete", message.ownerEmail || "message", { channel: message.channel, messageId });
      return { deleted: true };
    });

    tool("list_conversations", {
      title: "List direct message conversations",
      description: "Your direct message conversations, most recent first.",
      annotations: readOnly,
    }, () => ({ conversations: data.conversations(ctx.email) }));

    tool("read_conversation", {
      title: "Read a direct message conversation",
      description: "Recent direct messages between you and another user, oldest first.",
      inputSchema: { username },
      annotations: readOnly,
    }, ({ username: name }) => data.readConversation(ctx.email, name));

    tool("send_direct_message", {
      title: "Send a direct message",
      description: "Send a direct message to someone as yourself. It shows a \"sent through MCP\" label.",
      inputSchema: {
        username,
        text: z.string().min(1).max(2000),
        reply_to_message_id: z.string().max(80).optional(),
      },
      annotations: writes,
    }, ({ username: name, text, reply_to_message_id: replyTo }) => data.sendDirectMessage(ctx.email, name, text, replyTo));

    tool("list_private_channels", {
      title: "List private channels",
      description: "The private channels you are a member of, with your rank and unread count.",
      annotations: readOnly,
    }, () => ({ channels: data.listPrivateChannels(ctx.email) }));

    tool("read_private_channel", {
      title: "Read a private channel",
      description: "Recent messages in a private channel you are a member of, oldest first.",
      inputSchema: { channel_id: z.string().min(1).max(80) },
      annotations: readOnly,
    }, ({ channel_id: channelId }) => data.readPrivateChannel(ctx.email, channelId));

    tool("send_private_message", {
      title: "Send a private channel message",
      description: "Post a message in a private channel you are a member of. It shows a \"sent through MCP\" label.",
      inputSchema: {
        channel_id: z.string().min(1).max(80),
        text: z.string().min(1).max(2000),
        reply_to_message_id: z.string().max(80).optional(),
      },
      annotations: writes,
    }, ({ channel_id: channelId, text, reply_to_message_id: replyTo }) => data.sendPrivateMessage(ctx.email, channelId, text, replyTo));

    tool("update_profile", {
      title: "Update my profile",
      description: "Change your display name, username, pronouns or bio. Usernames can change once a week. Leave out anything you don't want to change.",
      inputSchema: {
        display_name: z.string().min(1).max(20).optional(),
        username: z.string().min(1).max(21).optional(),
        pronouns: z.string().max(40).optional(),
        bio: z.string().max(300).optional(),
      },
      annotations: writes,
    }, async ({ display_name: displayName, username: handle, pronouns, bio }) => {
      if (displayName !== undefined) actions.renameUser(ctx.email, displayName.trim());
      if (handle !== undefined) await data.setHandle(ctx.email, handle);
      if (pronouns !== undefined || bio !== undefined) actions.updateProfileAs(ctx.email, { pronouns, bio });
      return data.myProfile(ctx.email);
    });

    tool("set_status", {
      title: "Set my status",
      description: "Set your presence status.",
      inputSchema: { status: z.enum(["online", "idle", "dnd", "invisible"]) },
      annotations: writes,
    }, ({ status }) => ({ status: actions.applyStatus(ctx.email, status) }));

    tool("set_name_color", {
      title: "Set my name color",
      description: "Set your name color: a hex color like #ff69b4, a CSS color name, a flag or gradient like flag:trans or gradient:sunset, or \"default\".",
      inputSchema: { color: z.string().min(1).max(40) },
      annotations: writes,
    }, ({ color }) => ({ color: actions.applyNameColor(ctx.email, color.trim().toLowerCase() === "default" ? null : color) ?? "default" }));

    tool("update_privacy_settings", {
      title: "Update privacy settings",
      description: "Change who can direct message you and whether others see when you were last online.",
      inputSchema: {
        who_can_message: z.enum(["everyone", "verified", "nobody"]).optional(),
        show_last_seen: z.boolean().optional(),
      },
      annotations: writes,
    }, ({ who_can_message: dmPrivacy, show_last_seen: showLastSeen }) => {
      data.setSettings(ctx.email, { dmPrivacy, showLastSeen });
      const settings = data.settings(ctx.email);
      return { who_can_message: settings.dmPrivacy, show_last_seen: settings.showLastSeen };
    });

    if (!STAFF.includes(ctx.role)) return server;

    const target = (name) => {
      const email = data.emailForHandle(name);
      if (!email) throw Object.assign(new Error(`no user called ${name}`), { expose: true, statusCode: 404 });
      return email;
    };
    const moderate = (action, name, run, details = {}) => {
      const email = target(name);
      try {
        const outcome = run(email);
        audit(action, email, details);
        return outcome;
      } catch (error) {
        audit(action, email, { ...details, failure: error.message }, error.statusCode === 403 ? "denied" : "failed");
        throw error;
      }
    };

    tool("lookup_user", {
      title: "Look up a user (staff)",
      description: "Moderation details for a user: role, ban and mute state, visibility and whether they're online.",
      inputSchema: { username },
      annotations: readOnly,
    }, ({ username: name }) => data.moderationInfo(target(name)));

    tool("mute_user", {
      title: "Mute a user (staff)",
      description: "Stop someone from sending messages, for a number of minutes or indefinitely.",
      inputSchema: {
        username,
        minutes: z.number().int().min(1).max(525600).optional().describe("leave out to mute indefinitely"),
        reason: z.string().max(500).optional(),
      },
      annotations: destructive,
    }, ({ username: name, minutes, reason }) => moderate("user.mute", name,
      (email) => actions.muteUser(ctx.email, email, minutes ?? null, reason),
      { reason: reason || "no reason given", duration: minutes ?? "indefinite" }));

    tool("unmute_user", {
      title: "Unmute a user (staff)",
      inputSchema: { username },
      annotations: writes,
    }, ({ username: name }) => moderate("user.unmute", name, (email) => actions.unmuteUser(ctx.email, email)));

    tool("kick_user", {
      title: "Kick a user (staff)",
      description: "Disconnect someone from chat™. They can rejoin.",
      inputSchema: { username, reason: z.string().max(500).optional() },
      annotations: destructive,
    }, ({ username: name, reason }) => moderate("user.kick", name,
      (email) => actions.kickUser(ctx.email, email, reason), { reason: reason || "no reason given" }));

    tool("list_reports", {
      title: "List reports (staff)",
      description: "User reports waiting for staff, 50 per page.",
      inputSchema: {
        status: z.enum(["open", "resolved", "dismissed", "all"]).optional(),
        search: z.string().max(100).optional(),
        page: z.number().int().min(1).max(10000).optional(),
      },
      annotations: readOnly,
    }, ({ status, search, page }) => data.reports({ status: status ?? "open", search: search ?? "", page: page ?? 1 }));

    tool("get_report", {
      title: "Get a report (staff)",
      description: "A report with its evidence, notes and history.",
      inputSchema: { report_id: z.number().int().min(1) },
      annotations: readOnly,
    }, ({ report_id: id }) => data.report(id));

    tool("set_report_status", {
      title: "Resolve, dismiss or reopen a report (staff)",
      inputSchema: { report_id: z.number().int().min(1), status: z.enum(["open", "resolved", "dismissed"]) },
      annotations: writes,
    }, ({ report_id: id, status }) => data.setReportStatus(ctx, id, status));

    tool("add_report_note", {
      title: "Add an internal note to a report (staff)",
      inputSchema: { report_id: z.number().int().min(1), note: z.string().min(1).max(1000) },
      annotations: writes,
    }, ({ report_id: id, note }) => data.addReportNote(ctx, id, note));

    if (!ADMINS.includes(ctx.role)) return server;

    tool("ban_user", {
      title: "Ban a user (admin)",
      description: "Ban someone and the IP they last used. They can't sign in until unbanned.",
      inputSchema: { username, reason: z.string().max(500).optional() },
      annotations: destructive,
    }, ({ username: name, reason }) => moderate("user.ban", name,
      (email) => actions.banUser(ctx.email, email, reason), { reason: reason || "no reason given" }));

    tool("unban_user", {
      title: "Unban a user (admin)",
      inputSchema: { username },
      annotations: writes,
    }, ({ username: name }) => moderate("user.unban", name, (email) => actions.unbanUser(ctx.email, email)));

    tool("hide_user", {
      title: "Hide a user from user lists (admin)",
      inputSchema: { username },
      annotations: writes,
    }, ({ username: name }) => moderate("user.hide", name, (email) => actions.setUserHidden(ctx.email, email, true)));

    tool("unhide_user", {
      title: "Show a hidden user in user lists (admin)",
      inputSchema: { username },
      annotations: writes,
    }, ({ username: name }) => moderate("user.unhide", name, (email) => actions.setUserHidden(ctx.email, email, false)));

    return server;
  }

  const HTTP_PATHS = new Set(["/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]);

  function handles(url) {
    return HTTP_PATHS.has(url.pathname);
  }

  async function handleHttp(req, res, url) {
    const path = url.pathname;
    const isMetadata = path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp";
    const isAuthMetadata = path === "/.well-known/oauth-authorization-server";
    if (!handles(url)) return false;
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return true;
    }
    if (!authServer) {
      send(res, 503, { error: "MCP is not configured on this server" });
      return true;
    }
    if (isMetadata) {
      send(res, 200, {
        resource: resourceUrl(req),
        resource_name: "chat™",
        authorization_servers: [authServer],
        bearer_methods_supported: ["header"],
        scopes_supported: SCOPES,
      });
      return true;
    }
    if (isAuthMetadata) {
      try {
        if (!authServerMetadata || Date.now() - authServerMetadata.at > 60 * 60 * 1000) {
          const response = await fetch(`${authServer}/.well-known/oauth-authorization-server`);
          if (!response.ok) throw new Error(`authorization server returned ${response.status}`);
          authServerMetadata = { body: await response.json(), at: Date.now() };
        }
        send(res, 200, authServerMetadata.body);
      } catch (error) {
        console.error("mcp authorization server metadata failed:", error);
        send(res, 502, { error: "server_error" });
      }
      return true;
    }
    try {
      await handleMcp(req, res);
    } catch (error) {
      console.error("mcp request failed:", error);
      if (!res.headersSent) rpcError(res, 500, "internal server error");
    }
    return true;
  }

  return { handles, handleHttp };
}
