# API

chat™ API documentation, most of this is used exclusively by the site but once again it's 5am so why not document it all, helps me as well

## Auth

there are two ways a request proves who it is, and which one a route wants depends on the route:

* **cookie** - the `session` cookie, set on `/clerk-login` and `/guest`. used by the server-rendered pages, `/me`, `/upload`, and every admin `GET`
* **body field** - a `"session"` key inside the JSON body. used by every admin `POST`

the session id is the same value either way, it's just stored in both a cookie and localstorage

## Sign-in/session

### `POST /clerk-login`
verifies a clerk JWT and starts a new session on the site that's saved to localstorage

**body:** `{ "token": "<clerk session jwt>" }`

**response:** `{ "session": "<session id>" }`

**rate limit:** 30/hour per IP

### `GET /me`
returns most basic identity possible

returns 401 if session is invalid

**response:** `{ "username": string | null, "guest": boolean }`

### `GET /guest?username=[username]`
creates a new guest session, disabled if guest logins are turned off. the username is ignored if it's invalid or already taken

**rate limit:** 10/hour per IP

### `GET /signout`
deletes your session and clears the cookie

---

## Profile/uploads

### `POST /upload?avatar=<0|1>`
uploads a file to R2

refuses banned users, and refuses muted users for everything except avatars

**response:** `{ url: "<public s3 url>" }`

**rate limit:** 50/hour per IP

### `POST /upload?banner=1`
uploads a profile banner and saves it on the caller's profile. the previous banner object is deleted

multipart field `file`. PNG, JPEG, WebP or GIF (checked by magic bytes), 5 MB max. refuses guests (`403`), banned and muted users

**errors:** `403 "guests can't set a banner"`, `413 "banner must be 5 MB or smaller"`, `400 "banner must be a PNG, JPEG, WebP or GIF"`

**response:** `{ url: "<public s3 url>" }`

### socket events

* `setProfileAppearance({ theme, bannerFocus })` - `theme` is `{ preset }` (an id from `app/name-colors.js`), `{ top, bottom }` (hex `#rrggbb`), or `null` to clear; `bannerFocus` is `{ x, y }` in percent, clamped to 0-100. either field can be left out. refuses guests; errors come back as `commandError`
* `removeBanner()` - clears the caller's banner and deletes the object
* `setCustomStatus({ emoji, text, expiresAt }, ack?)` - `emoji` is `""`, a unicode emoji or an existing `:custom:` shortcode; `text` is trimmed, at most 100 characters, and refused if it embeds media from a host outside the allowed list; `expiresAt` is `null` (never) or a ms epoch after now and at most 7 days ahead. both empty clears the status. refuses guests and muted users. `ack` gets `{ success, error? }`; without one, errors come back as `commandError`
* `clearCustomStatus()` - clears the caller's custom status. expired statuses are also cleared by a sweep every minute
* `savedProfile(profile)` - sent to every socket of the owner after any profile change (`setBio`, `setPronouns`, `setProfileAppearance`, `removeBanner`, banner upload, custom status changes and expiry)
* `profileUpdated(username)` - sent to everyone else after a profile change, unless the owner is invisible or either side has blocked the other. clients should refetch with `getProfile`
* `getProfile(username)` → `profileData` - includes `banner: { url, focusX, focusY } | null`, `theme: { top, bottom, preset } | null` and `customStatus: { emoji, text, expiresAt } | null` (`null` for guests, expired statuses, and while the owner is invisible unless it's your own profile; `userlist` entries carry the same field). if the viewer blocked the owner: `{ username, blockedByMe: true, isGuest }`; if the owner blocked the viewer: `{ username, unavailable: true }`. `userlist` entries are reduced the same way, with `online` kept

---

## Emoji

emoji live in R2 under the `emojis/` prefix and are synced into the database at startup and by `POST /admin/emoji/sync`. there is no submission queue - emoji are added by putting them in the bucket

### `GET /admin/emoji/list`
every custom emoji currently known

**response:** `{ "emojis": [{ "shortcode": string, "url": string }] }`

**requires:** admin/owner

### `POST /admin/emoji/delete`
removes an emoji from the database and deletes the object from R2

**body:** `{ "session": string, "shortcode": string }`

**requires:** admin/owner

### `POST /admin/emoji/sync`
re-reads the `emojis/` prefix in R2, adds emoji that are missing from the database and drops ones whose object is gone

**body:** `{ "session": string }`

**response:** `{ "success": true, "added": number, "removed": number }`

**requires:** admin/owner

---

## Public Info

### `GET /maintenance`
**response:** `{ "maintenance": boolean, "reason": string, "guestsDisabled": boolean}`

### `GET /config`
**response:** `{ "port": number }`

### `GET /stats`
cached (10m) server-wide stats

**response:** `{ "users": number, "messages": number, "emoji": number, "totalSize": number, "uploads": number }`

### `GET /channels`
**response:** `{ "channels": [{ "name": string, "created_at": number }] }`

### `GET /version`
compares local git HEAD to github repo and reports how far ahead/behind it is

`?refresh=1` skips the 10 minute cache, and is ignored for anyone who isn't admin/owner

**response:** `{ "upToDate": boolean | null, "behind"?: number, "ahead"?: number, "latestCommit": string, "currentCommit": string }`

**rate limit:** 30/minute per IP

### `GET /messages`
public message dump (all channels, 5s cached)

**response:** `{ "messages": [...] }`

**rate limit:** 10/minute per IP

---

## Admin (home)

every one of these takes the session in the body and re-checks the role on each call

### `POST /admin/mutechat`
toggles chat-wide mute, persists across restarts

**body:** `{ "session": string }`

**response:** `{ "success": true, "muted": boolean }`

**requires:** owner

### `POST /admin/maintenance`
a non-empty reason turns maintenance on, an empty one turns it off

**body:** `{ "session": string, "reason": string }`

**requires:** owner

### `POST /admin/guests`
blocks or allows guest sign-ins, persists across restarts. blocking also deletes every guest session and disconnects connected guests

**body:** `{ "session": string, "disabled": boolean }`

**response:** `{ "success": true, "guestsDisabled": boolean }`

**requires:** owner

### `POST /admin/clear`
wipes the messages in one channel

**body:** `{ "session": string, "channel"?: string }` (defaults to `main`)

**requires:** admin/owner

### `POST /admin/verify` / `POST /admin/unverify`
grants or removes the blue check. verifying also promotes a plain user to mod, unverifying demotes a mod back to user

**body:** `{ "session": string, "email": string }`

**requires:** owner

### `POST /admin/redverify` / `POST /admin/unredverify`
grants or removes the red check

**body:** `{ "session": string, "email": string }`

**requires:** owner

### `POST /admin/hide` / `POST /admin/unhide`
hides or unhides someone from the user list

**body:** `{ "session": string, "email": string }`

**requires:** admin/owner

---

## Admin (users)

`ban`, `kick`, `mute` and `role` all refuse to act on a target whose role is equal to or higher than yours

### `GET /admin/user/info?email=<email>`
everything the admin panel shows about one user

**requires:** admin/owner

### `GET /admin/user/sessions?email=<email>`
that user's active clerk sessions

**requires:** admin/owner

### `GET /admin/user/clerk-status?email=<email>`
**response:** `{ "clerkBanned": boolean }`

**requires:** admin/owner

### `POST /admin/user/color`
sets someone's name color. `color` is a hex color, a CSS color name or one of `flag:pride`, `flag:trans`, `flag:bi`, `flag:nb`, `flag:lesbian`, `flag:gay`; `null` resets it to the default. refuses targets with an equal or higher role, except yourself

**body:** `{ "session": string, "email": string, "color": string | null }`

**response:** `{ "success": true, "color": string | null }`

**requires:** admin/owner

### `POST /admin/user/ban`
bans the account and the IP it was last seen on. the IP is recorded on the ban row so unbanning can reverse it

**body:** `{ "session": string, "email": string, "reason"?: string }`

**requires:** admin/owner

### `POST /admin/user/unban`
lifts the ban and the IP ban that came with it

**body:** `{ "session": string, "email": string }`

**requires:** admin/owner

### `POST /admin/user/kick`
**body:** `{ "session": string, "email": string, "reason"?: string }`

**requires:** mod/admin/owner

### `POST /admin/user/mute` / `POST /admin/user/unmute`
duration is in minutes, omit it for a permanent mute

**body:** `{ "session": string, "email": string, "duration"?: number, "reason"?: string }`

**requires:** mod/admin/owner

### `POST /admin/user/custom-status/clear`
clears a user's custom status. refuses equal-or-higher targets

**body:** `{ "session": string, "email": string }`

**requires:** mod/admin/owner

### `POST /admin/user/role`
writes the role locally and back to clerk `publicMetadata.role`. admins can only set `user` or `mod`, only an owner can set or remove `owner`, and nobody can change their own

**body:** `{ "session": string, "email": string, "role": "user"|"mod"|"admin"|"owner" }`

**requires:** admin/owner

### `POST /admin/user/revoke-session`
revokes one clerk session by id

**body:** `{ "session": string, "sessionId": string }`

**requires:** admin/owner

### `POST /admin/user/revoke-all-sessions`
**body:** `{ "session": string, "email": string }`

**response:** `{ "success": true, "revokedCount": number }`

**requires:** admin/owner

### `POST /admin/user/ban-clerk`
bans the clerk account itself, not just the chat account

**body:** `{ "session": string, "email": string }`

**requires:** owner

---

## MCP

chat™ runs a stateless Streamable HTTP MCP server at `/mcp`. clients sign users in with Clerk OAuth; the server checks each access token with `authenticateRequest({ acceptsToken: "oauth_token", audience })`, where the audience is `MCP_RESOURCE_URL` (or `<origin>/mcp`).

a request is refused unless the account has signed in to chat™ on the web at least once, isn't banned, has "allow MCP access" turned on in settings, and hasn't disconnected that client. every client that connects is listed in settings → connected apps.

### `GET /.well-known/oauth-protected-resource/mcp`
protected resource metadata (RFC 9728). also served at `/.well-known/oauth-protected-resource`

**response:** `{ "resource": string, "authorization_servers": [string], "bearer_methods_supported": ["header"], "scopes_supported": ["profile", "email"] }`

### `GET /.well-known/oauth-authorization-server`
Clerk's authorization server metadata, cached for an hour, for clients that look for it on this origin

### `POST /mcp`
JSON-RPC over Streamable HTTP. without a valid token it returns 401 with `WWW-Authenticate: Bearer resource_metadata="..."`. `GET` and `DELETE` return 405 because there are no sessions

**tools for everyone:** `get_my_profile`, `list_channels`, `read_channel`, `search_messages`, `list_online_users`, `get_user_profile`, `send_message`, `add_reaction`, `remove_reaction`, `delete_message`, `list_conversations`, `read_conversation`, `send_direct_message`, `update_profile`, `set_status`, `set_name_color`, `update_privacy_settings`

**mod+:** `lookup_user`, `mute_user`, `unmute_user`, `kick_user`, `list_reports`, `get_report`, `set_report_status`, `add_report_note`, and `delete_message` works on anyone's message

**admin+:** `ban_user`, `unban_user`, `hide_user`, `unhide_user`

users are addressed by username and no tool returns email addresses. messages sent through MCP are stored with `via = "mcp"` and show a "sent through MCP" label. moderation actions use the same rules as the admin panel and are logged with `source: "MCP"`

---

## Webhooks

### `POST /clerk-webhook`
verified with `CLERK_WEBHOOK_SIGNING_SECRET`. on `session.revoked`, `session.ended` or `session.removed` the matching sockets are disconnected
