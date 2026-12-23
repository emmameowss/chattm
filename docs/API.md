# API

chat™ API documentation, most of this is used exclusively by the site but once again it's 5am so why not document it all, helps me as well

## Auth

authenticated site requests use the `HttpOnly`, `SameSite=Lax` `session` cookie set by `/clerk-login`. Browser JavaScript does not receive the app session ID. State-changing requests must come from the same origin.

## Sign-in/session

### `POST /clerk-login`
verifies a Clerk JWT and starts a new session in an HttpOnly cookie

**body:** `{ "token": "<clerk session jwt>" }`

**response:** `{ "success": true }`

**rate limit:** 30/hour per IP

### `GET /me`
returns most basic identity possible

returns 401 if session is invalid

**response:** `{ "username": string | null }` (the display name)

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

multipart field `file`. PNG, JPEG, WebP or GIF (checked by magic bytes), 5 MB max. refuses banned and muted users

**errors:** `413 "banner must be 5 MB or smaller"`, `400 "banner must be a PNG, JPEG, WebP or GIF"`

**response:** `{ url: "<public s3 url>" }`

### socket events

* `setProfileAppearance({ theme, nameplate, avatarRing, bannerFocus })` - `theme` is `{ preset }` (an id from `app/public/js/shared/name-colors.js`), `{ top, bottom }` (hex `#rrggbb`), or `null` to clear; `nameplate` is an id from `app/public/js/shared/name-colors.js`, `custom:#rrggbb:#rrggbb`, or `null` to clear, and is sent on `userlist` entries; `avatarRing` takes the same values and is sent wherever an avatar is; `bannerFocus` is `{ x, y }` in percent, clamped to 0-100. any field can be left out. errors come back as `commandError`
* `removeBanner()` - clears the caller's banner and deletes the object
* `setCustomStatus({ emoji, text, expiresAt }, ack?)` - `emoji` is `""`, a unicode emoji or an existing `:custom:` shortcode; `text` is trimmed, at most 100 characters, and refused if it embeds media from a host outside the allowed list; `expiresAt` is `null` (never) or a ms epoch after now and at most 7 days ahead. both empty clears the status. refuses muted users. `ack` gets `{ success, error? }`; without one, errors come back as `commandError`
* `clearCustomStatus()` - clears the caller's custom status. expired statuses are also cleared by a sweep every minute
* `savedProfile(profile)` - sent to every socket of the owner after any profile change (`setBio`, `setPronouns`, `setProfileAppearance`, `removeBanner`, banner upload, custom status changes and expiry)
* `profileUpdated(handle)` - sent to everyone else after a profile change, unless the owner is invisible or either side has blocked the other. clients should refetch with `getProfile`
* `getProfile(handle, at?)` → `profileData` - takes a username (handle, `@` optional). `at` (ms epoch, optional) is only honoured for mod+: it returns whoever held that handle at that time, using the username history, so old @mentions lead to the right person. everyone else always gets the current holder. includes `username` (display name), `handle`, `banner: { url, focusX, focusY } | null`, `theme: { top, bottom, preset } | null` and `customStatus: { emoji, text, expiresAt } | null` (`null` for expired statuses, and while the owner is invisible unless it's your own profile; `userlist` entries carry the same field). if the viewer blocked the owner: `{ username, handle, blockedByMe: true }`; if the owner blocked the viewer: `{ username, handle, unavailable: true }`. `userlist` entries are reduced the same way, with `online` kept

---

## Usernames

every account has a **display name** (the `usernames` table; free text, 1-20 letters, numbers, spaces or hyphens, not unique) and a **username** (the `handles` table; unique, `^[a-z0-9_-]{4,20}$`, stored lowercase). wire payloads keep `username` for the display name and add `handle` for the username. people are looked up by handle everywhere: commands, @mentions, DMs, private channel invites and member actions, reports, `getProfile` and MCP

the username is the Clerk username. enable "Sign-up with username" and "Sign-in with username" in the Clerk dashboard (User & authentication → Username) and set the length to 4-20. `/clerk-login` and the `user.updated` webhook copy a Clerk username in; changes made in chat™ are written to Clerk first and only saved once Clerk accepts them

every username change is recorded in `handle_history` (old, new, time, and source `user`, `clerk` or `reassigned`). it is shown only to staff: the admin user detail includes `handleHistory: [{ oldHandle, newHandle, changedAt, source }]`, newest first. deleting an account deletes its history

existing accounts were given a username derived from their display name, marked unconfirmed. until they confirm it, it isn't in Clerk, so they can't sign in with it

### socket events

* `savedHandle({ handle, confirmed })` - sent on connect and whenever the username changes. `confirmed: false` means the client should ask the user to confirm or change it
* `setHandle(username)` - sets your username. `@` and case are ignored. refused when invalid, taken (locally or in Clerk), or within 7 days of your last change; confirming a derived username unchanged doesn't count as a change. errors come back as `commandError`, plus `handleTaken(username)` when it's taken
* `handleSaved(username)` - sent to your sockets after `setHandle` succeeds
* `setUsername(name)` - sets your display name. no uniqueness check
* `userlist` entries, messages (`handle`, and `replyTo.handle`), DM peers and private channel members/invites/search results carry `handle`. messages show the sender's current display name. `mentions` holds handles

---

## Emoji

emoji live in R2 under the `emojis/` prefix and are synced into the database at startup and by `POST /admin/emoji/sync`. there is no submission queue - emoji are added by putting them in the bucket

### `GET /admin/emoji/list`
every custom emoji currently known

**response:** `{ "emojis": [{ "shortcode": string, "url": string }] }`

**requires:** admin/owner

### `POST /admin/emoji/delete`
removes an emoji from the database and deletes the object from R2

**body:** `{ "shortcode": string }`

**requires:** admin/owner

### `POST /admin/emoji/sync`
re-reads the `emojis/` prefix in R2, adds emoji that are missing from the database and drops ones whose object is gone

**body:** `{}`

**response:** `{ "success": true, "added": number, "removed": number }`

**requires:** admin/owner

---

## Public Info

### `GET /maintenance`
**response:** `{ "maintenance": boolean, "reason": string, "until": number | null }`

`until` is the scheduled end as a Unix timestamp in milliseconds, or `null` when maintenance has no end time

### `GET /config`
**response:** `{ "port": number }`

### `GET /stats`
cached (10m) server-wide stats

**response:** `{ "users": number, "messages": number, "emoji": number, "totalSize": number, "uploads": number }`

### `GET /online`
number of accounts online right now, the same count the chat shows (invisible users are left out). Used by the login page

**response:** `{ "count": number }`

**rate limit:** 30/minute per IP

### `GET /download`
desktop app download page. The page reads the latest release from the `emmameowss/chattm-desktop` GitHub repo in the browser. Requests from the desktop app (user agent containing `chattm-desktop/`) are redirected to `/`

### `GET /channels`
**response:** `{ "channels": [{ "name": string, "created_at": number }] }`

### `GET /version`
compares local git HEAD to github repo and reports how far ahead/behind it is

`?refresh=1` skips the 10 minute cache, and is ignored for anyone who isn't admin/owner

**response:** `{ "upToDate": boolean | null, "behind"?: number, "ahead"?: number, "latestCommit": string, "currentCommit": string }`

**rate limit:** 30/minute per IP

### `GET /messages`
returns public channel messages to signed-in users (all channels, not cached by clients)

**response:** `{ "messages": [...] }`

**rate limit:** 10/minute per IP

### channel read state (socket events)

the server keeps a per-account "last read" time for every public channel (`channel_reads`). the first time an account sees a channel it starts at zero unread

* `channelSummaries([{ name, unread, lastMessage }])` - sent on connect and to every socket of the account whenever one of its channels is marked read. one entry per channel in `channels` order. `unread` counts messages after the last read time, excluding your own, system messages and authors you blocked. `lastMessage` is `{ id, username, text, image, time }` or `null`
* `getChannelSummaries()` ack → `{ success, summaries }`
* `markChannelRead({ channel })` ack → `{ success }` - also done by `switchChannel`
* `getOlderMessages({ channel, before })` ack → `{ success, messages }` - up to 50 messages older than `before` (ms epoch), oldest first, shaped like `history`
* `channelPreview({ channel, message: { id, username, text, image, time } })` - sent alongside `channelActivity` to sockets that aren't in that channel
* `leaveView(scope)` - `scope` is `"channel"`, `"private"` or `"dm"`. tells the server the client stopped looking at that view, so it gets `channelPreview`s and unread counts for it again. used by the iOS app when backing out of a conversation
* `switchChannel` to the channel the socket is already in re-sends `history` and `switchedChannel` and marks it read

---

## Admin (home)

each request uses the HttpOnly session cookie and re-checks the role on every call

### `POST /admin/mutechat`
toggles chat-wide mute, persists across restarts

**body:** `{}`

**response:** `{ "success": true, "muted": boolean }`

**requires:** owner

### `POST /admin/maintenance`
a non-empty reason turns maintenance on, an empty one turns it off. with `edit: true` it changes the reason of an active maintenance and keeps its end time

`minutes` ends maintenance automatically after that many minutes (whole number, up to 10080). `0` or omitted means no end time. mods and above keep access during maintenance; everyone else is disconnected and shown the maintenance page

if nobody can sign in to turn it off, run `node scripts/maintenance-off.js` in `server/` and restart the server

**body:** `{ "reason": string, "minutes"?: number, "edit"?: boolean }`

**response:** `{ "success": true, "maintenance": boolean, "reason": string, "until": number | null }`

**requires:** owner

### `POST /admin/clear`
wipes the messages in one channel

**body:** `{ "channel"?: string }` (defaults to `main`)

**requires:** admin/owner

### `POST /admin/verify` / `POST /admin/unverify`
grants or removes the blue check. verifying also promotes a plain user to mod, unverifying demotes a mod back to user

**body:** `{ "email": string, "reason"?: string }` (up to 200 characters, shown to the user in their notification; ignored when removing)

**requires:** owner

### `POST /admin/redverify` / `POST /admin/unredverify`
grants or removes the red check

**body:** `{ "email": string, "reason"?: string }` (up to 200 characters, shown to the user in their notification; ignored when removing)

**requires:** owner

### `POST /admin/hide` / `POST /admin/unhide`
hides or unhides someone from the user list

**body:** `{ "email": string }`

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

**body:** `{ "email": string, "color": string | null }`

**response:** `{ "success": true, "color": string | null }`

**requires:** admin/owner

### `POST /admin/user/ban`
bans the account and the IP it was last seen on. the IP is recorded on the ban row so unbanning can reverse it

**body:** `{ "email": string, "reason"?: string }`

**requires:** admin/owner

### `POST /admin/user/unban`
lifts the ban and the IP ban that came with it

**body:** `{ "email": string }`

**requires:** admin/owner

### `POST /admin/user/kick`
**body:** `{ "email": string, "reason"?: string }`

**requires:** mod/admin/owner

### `POST /admin/user/mute` / `POST /admin/user/unmute`
duration is in minutes, omit it for a permanent mute

**body:** `{ "email": string, "duration"?: number, "reason"?: string }`

**requires:** mod/admin/owner

### `POST /admin/user/custom-status/clear`
clears a user's custom status. refuses equal-or-higher targets

**body:** `{ "email": string }`

**requires:** mod/admin/owner

### `POST /admin/user/badge/add`
adds a profile badge shown only under details on the user's full profile. labels are 1–32 characters and can't look like a verification badge; the emoji is optional (one unicode emoji or an existing `:custom:` one). at most 12 per user. admins can badge themselves or lower roles

**body:** `{ "email": string, "label": string, "emoji"?: string, "color"?: "pink"|"red"|"orange"|"yellow"|"green"|"teal"|"blue"|"purple"|"gray" }`

**requires:** admin/owner

### `POST /admin/user/badge/remove`
removes one profile badge by id, whether staff-given or picked from the catalog

**body:** `{ "email": string, "id": number }`

**requires:** admin/owner

### `GET /admin/badges/catalog`
lists the self-assigned badge catalog with how many people picked each one, plus the per-user pick limit (6)

**requires:** admin/owner

### `POST /admin/badges/catalog/add`
adds a catalog badge people can pick in settings. same label, emoji and colour rules as `/admin/user/badge/add`; labels are unique, and the catalog holds at most 100

**body:** `{ "label": string, "emoji"?: string, "color"?: string }`

**requires:** admin/owner

### `POST /admin/badges/catalog/update`
edits a catalog badge. everyone who picked it sees the change

**body:** `{ "id": number, "label": string, "emoji"?: string, "color"?: string }`

**requires:** admin/owner

### `POST /admin/badges/catalog/delete`
deletes a catalog badge and removes it from everyone who picked it

**body:** `{ "id": number }`

**requires:** admin/owner

### `POST /admin/user/role`
writes the role locally and back to clerk `publicMetadata.role`. admins can only set `user` or `mod`, only an owner can set or remove `owner`, and nobody can change their own

**body:** `{ "email": string, "role": "user"|"mod"|"admin"|"owner" }`

**requires:** admin/owner

### `POST /admin/user/2fa-exempt`
lets an account into the admin panel without two-factor enabled on Clerk. owners can't change their own

**body:** `{ "email": string, "exempt": boolean }`

**response:** `{ "success": true, "twoFactorExempt": boolean }`

**requires:** owner

### `POST /admin/user/revoke-session`
revokes one clerk session by id

**body:** `{ "sessionId": string }`

**requires:** admin/owner

### `POST /admin/user/revoke-all-sessions`
**body:** `{ "email": string }`

**response:** `{ "success": true, "revokedCount": number }`

**requires:** admin/owner

### `POST /admin/user/ban-clerk`
bans the clerk account itself, not just the chat account

**body:** `{ "email": string }`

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

users are addressed by username (their unique handle, `@` optional) and no tool returns email addresses. results give `username` (the handle) and `display_name`. `update_profile` takes `display_name` and `username`; usernames go through the same rules and weekly limit as `setHandle`, and are saved to Clerk. messages sent through MCP are stored with `via = "mcp"` and show a "sent through MCP" label. moderation actions use the same rules as the admin panel and are logged with `source: "MCP"`

---

## Webhooks

### `POST /clerk-webhook`
verified with `CLERK_WEBHOOK_SIGNING_SECRET`. on `session.revoked`, `session.ended` or `session.removed` the matching sockets are disconnected. on `user.updated`, a changed Clerk username is copied in as the account's username (Clerk wins; see Usernames)
