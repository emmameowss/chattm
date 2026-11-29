# Private Channels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Invite-only channels that any user can create, with creator, manager and member ranks, that staff cannot read except for a single reported message.

**Architecture:** A new `server/private-channels.js` holds its own SQLite store (`createPrivateChannelStore(database)`) and a socket service (`createPrivateChannelService(deps)`), the same way `dm.js` and `createDmStore` keep DMs out of public tables. `server.js` injects shared rules (posting checks, content validation, cooldowns, blocks, identity) and wires the service into the connection handler, bans, account deletion, reports, export and MCP. The client renders private channels in the existing channel list with a lock icon, reuses `renderMessage()` for their messages, and gets a tabbed settings modal.

**Tech Stack:** Node ESM, better-sqlite3 (synchronous), Socket.IO, `node:test`, plain browser JS.

**Spec:** `docs/superpowers/specs/2026-11-29-private-channels-design.md`

## Global Constraints

- Work on the `dev` branch. Never push.
- Commits use a Conventional Commits subject only, for example `feat(private): ...`. No body and no trailers.
- No code comments.
- `server/` uses 2-space indent and double quotes. `private-channels.js` may follow `dm.js`, which uses single quotes; pick one style and keep it for the whole file. `app/` scripts use 4-space indent, single quotes and no semicolons, except `app/app.js`, which keeps its existing style.
- CSS uses 4-space indent, one declaration per line, one selector per line, and a blank line between rules.
- Run tests from `server/` with `node --test`. `npm test` always fails.
- Names match `^[a-z0-9-]{1,24}$`. They aren't unique; the `id` (`randomUUID()`) is the key everywhere.
- Limits:
  - 5 channels created per user, 20 for `mod`, `admin` and `owner`, counted by `original_creator_email` over channels that still exist.
  - 50 per channel, counting members plus pending invites.
  - 10 pending outgoing invites per user.
- Permission values are `'managers'` or `'everyone'`. Defaults: `invite_perm='managers'`, `topic_perm='managers'`, `pin_perm='managers'`.
- Managers can always delete other people's messages. Only the creator can delete the channel or change anyone's manager status.
- Creator succession:
  1. The oldest manager by `promoted_at` becomes creator.
  2. With no managers, the oldest member by `joined_at` does.
  3. With no members left, the channel and everything in it is deleted.
- Invite refusals shown to users:
  - `"unavailable"` for a block in either direction between the invitee and any current member, or a banned invitee
  - `"doesn't accept invites"`
  - `"already a member"`
  - `"already invited"`
- Staff get no read path. Only a report snapshot of the one reported message, plus the channel's display name, ever reaches them.
- `action_logs` rows for private channels carry only the channel id, never the name, members or text.
- Both `postingError(email, role)` checks (per-user mute and the site-wide `chatMuted`) apply to sending and reacting in private channels.
- History page size is 100.

## Review Focus

- A user who is removed, leaves or gets banned while their socket is open must stop receiving that channel's events right away. Expect them to leave the `pc:<id>` room, get `pcRemoved`, and have `socket.currentPrivate` cleared. Tested in Task 3.
- A revoked session socket must not receive private content. Every emit of private content rechecks `getSession(socket.appSessionId)`, `isBanned` and membership, like `dm.js` `emitUser` does. Tested in Task 3.
- A `replyTo` id, or a `pcReact`, `pcEdit` or `pcPin` message id, must refer to a message in a channel the actor belongs to, and to the same channel as the request. Otherwise the reply would show text from another channel. Tested in Task 3.
- Switching to a public channel or a DM while a private channel is open clears `currentPrivate` and stops typing. Opening a private channel clears `currentChannel` and `currentDm`. Tested in Task 5.
- Inviting by a username whose case differs from the stored name must resolve to the same account, the same way `getEmailByUsername` does. Tested in Task 2.

---

## File Structure

- Create `server/private-channels.js` with the store and the service.
- Create `server/private-channels.test.js` with store and service tests, using an in-memory better-sqlite3 database and a fake `io`.
- Modify `server/db.js`:
  - instantiate the store
  - add the `user_settings.allow_channel_invites` migration
  - extend `getUserSettings` and `setUserSettings`
  - add the reports `CHECK` rebuild for `private_message`
- Modify `server/server.js`:
  - construct the service
  - make `leaveChannel` and `switchChannel` clear `currentPrivate`
  - add the connect hook
  - add the ban, account-delete and report hooks
  - add private data to `/me/export`
  - add the `HTTP_ACTIONS` entries if any HTTP route is added (none are planned)
- Modify `server/mcp.js` to add three user-scoped tools.
- Modify `app/app.js` for:
  - the private list and invites
  - the private view
  - unread badges
  - mentions
  - the settings modal logic
- Modify `app/index.html` for the gear button, the settings modal markup, the invite modal and the settings toggle.
- Modify `app/style.css` for the lock icon, invite rows, tabs and the settings modal.
- Modify `app/reports.js` to label `private_message` reports and show the channel name without a link.
- Modify `docs/API.md` and `app/privacy.html`.
- Modify `.gitignore` to add `.superpowers/`.

---

### Task 1: Private channel store

**Files:**
- Create: `server/private-channels.js` (export `createPrivateChannelStore`)
- Modify: `server/db.js` near `export const dmStore = createDmStore(db);` (line 1653)
- Modify: `.gitignore`
- Test: `server/private-channels.test.js`

**Interfaces:**
- Produces `createPrivateChannelStore(database)`, which creates these tables with `CREATE TABLE IF NOT EXISTS`:
  - `pc_channels(id TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT, creator_email TEXT NOT NULL, original_creator_email TEXT NOT NULL, created_at INTEGER NOT NULL, invite_perm TEXT NOT NULL DEFAULT 'managers' CHECK (invite_perm IN ('managers','everyone')), topic_perm …same…, pin_perm …same…)`
  - `pc_members(channel_id, email, rank CHECK (rank IN ('creator','manager','member')), joined_at, promoted_at, PRIMARY KEY(channel_id, email))`
  - `pc_invites(id PRIMARY KEY, channel_id, invitee_email, inviter_email, created_at, UNIQUE(channel_id, invitee_email))`
  - `pc_messages(id PRIMARY KEY, channel_id, owner_email, time INTEGER, payload_json, edited_at, pinned_at, deleted INTEGER DEFAULT 0)`, with an index on `(channel_id, time)`
  - `pc_reactions(message_id, email, emoji, PRIMARY KEY(message_id, email, emoji))`
  - `pc_reads(channel_id, email, last_read_time, PRIMARY KEY(channel_id, email))`
- Store methods. Channel objects use camelCase keys: `{ id, name, topic, creatorEmail, originalCreatorEmail, createdAt, invitePerm, topicPerm, pinPerm }`.
  - `createChannel({ id, name, creatorEmail, now }) -> channel`. It also inserts the creator as a member with rank `creator`.
  - `getChannel(id) -> channel | null`
  - `updateChannel(id, { name?, topic?, invitePerm?, topicPerm?, pinPerm? })`
  - `deleteChannel(id)` removes the channel's rows from all six tables in one transaction.
  - `countCreated(email) -> number`
  - `channelIdsOf(email) -> string[]`
  - `listForMember(email) -> Array<channel & { rank, unread }>`
  - `getMember(channelId, email) -> { email, rank, joinedAt, promotedAt } | null`
  - `listMembers(channelId) -> same[]`, ordered by rank, then `joinedAt`
  - `addMember(channelId, email, rank, now)`
  - `removeMember(channelId, email)` also deletes that person's `pc_reads` row.
  - `setRank(channelId, email, rank, now)` sets `promoted_at = now` when the rank becomes `manager`, and null when it becomes `member`.
  - `nextCreator(channelId, excludingEmail) -> email | null`
  - `seatCount(channelId) -> number` counts members plus invites.
  - `createInvite({ id, channelId, inviteeEmail, inviterEmail, now })`
  - `getInvite(id)`
  - `findInvite(channelId, email)`
  - `invitesFor(email)`
  - `invitesForChannel(channelId)`
  - `pendingSentCount(email)`
  - `deleteInvite(id)`
  - `addMessage({ id, channelId, ownerEmail, time, payload }) -> message`. A message is `{ id, channelId, ownerEmail, time, editedAt, pinnedAt, ...payload }`. Deleted rows are never returned.
  - `getMessage(id)`
  - `history(channelId, limit = 100)`, oldest first
  - `editMessage(id, text, now)`
  - `setPinned(id, nowOrNull)`
  - `pinned(channelId)`
  - `deleteMessage(id)`
  - `ownMessages(email)`
  - `toggleReaction(messageId, email, emoji, maxDistinct) -> 'added' | 'removed' | 'limit'`
  - `reactions(messageId) -> [{ email, emoji }]`
  - `markRead(channelId, email, time)`
  - `unreadCount(channelId, email) -> number` counts messages after `last_read_time` that aren't the reader's own.
- `db.js` exports `pcStore = createPrivateChannelStore(db)`.

- [ ] **Step 1: Switch to `dev`.** Run `git checkout dev`, or `git checkout -b dev` if it doesn't exist. Add `.superpowers/` to `.gitignore`.

- [ ] **Step 2: Write the failing tests** in `server/private-channels.test.js`, using `new Database(":memory:")` from `better-sqlite3`:

```js
test("createChannel seats the creator and counts toward their limit", () => {
  const s = createPrivateChannelStore(new Database(":memory:"));
  const c = s.createChannel({ id: "c1", name: "friends", creatorEmail: "a@x", now: 1 });
  assert.equal(c.invitePerm, "managers");
  assert.equal(s.getMember("c1", "a@x").rank, "creator");
  assert.equal(s.countCreated("a@x"), 1);
});

test("nextCreator prefers oldest manager, then oldest member", () => {
  // a creator; b joined 2; c joined 3, promoted 10; d joined 4, promoted 5
  assert.equal(s.nextCreator("c1", "a@x"), "d@x");
  s.removeMember("c1", "d@x"); s.removeMember("c1", "c@x");
  assert.equal(s.nextCreator("c1", "a@x"), "b@x");
  s.removeMember("c1", "b@x");
  assert.equal(s.nextCreator("c1", "a@x"), null);
});

test("inherited channels do not count toward countCreated", () => {
  // after setting the creator to b, countCreated("b@x") === 0 and countCreated("a@x") === 1
});

test("seatCount includes pending invites", () => { /* 2 members + 1 invite -> 3 */ });

test("unreadCount ignores own messages and respects markRead", () => {
  // b posts at 5, a posts at 6 -> unreadCount(a) === 1; markRead(a, 6) -> 0
});

test("toggleReaction enforces distinct emoji limit", () => { /* max 2: third distinct emoji -> 'limit' */ });

test("deleteChannel removes every row", () => {
  // all six tables have zero rows for c1 afterwards
});

test("history never returns deleted messages", () => {});
```

- [ ] **Step 3: Run the tests and confirm they fail.** Run `node --test private-channels.test.js`. Expected: FAIL, `createPrivateChannelStore` is not exported.

- [ ] **Step 4: Implement `createPrivateChannelStore`** in `server/private-channels.js`. Then wire `pcStore` into `db.js`.

- [ ] **Step 5: Run the tests.** Run `node --test`. Expected: all pass, including the existing suites.

- [ ] **Step 6: Commit.** Run `git add .gitignore server/private-channels.js server/private-channels.test.js server/db.js && git commit -m "feat(private): add private channel store"`

---

### Task 2: Membership, ranks, permissions and invites

**Files:**
- Modify: `server/private-channels.js` (add `createPrivateChannelService`)
- Modify: `server/db.js:1683-1704` for `allowChannelInvites` in `getUserSettings` and `setUserSettings`, plus the migration `ALTER TABLE user_settings ADD COLUMN allow_channel_invites INTEGER NOT NULL DEFAULT 1`
- Test: `server/private-channels.test.js`

**Interfaces:**
- Consumes the Task 1 store.
- `createPrivateChannelService(deps)` takes these deps:
  - `store`, `io`, `getSession(sessionId)`, `sessionAllowed(user)`, `isBanned(email)`, `getRole(email)`
  - `postingError(email, role) -> string | null`
  - `validateContent(text, image)`, which throws `{ message, statusCode }`
  - `consumeCooldown(email)`
  - `checkRateLimit(email, key, max, windowMs) -> boolean`
  - `identity(email)`, the same shape `dm.js` uses: `{ username, avatar, color, isToken, verified, redVerified }`
  - `getEmailByUsername(name)`
  - `hasBlock(a, b) -> boolean`, which is `dmStore.hasBlock`
  - `allowsInvites(email) -> boolean`
  - `isValidReactionEmoji(emoji)`, `maxReactions`, `summarizeReactions(reactions, viewerEmail)`
  - `leaveChannel(socket)`, `stopDmTyping(socket)`
  - `audit(email, action, channelId)`
  - `now = Date.now`, `newId = randomUUID`
- The service returns `{ attach(socket), joinRooms(socket), removeEverywhere(email), reportEvidence(user, messageId), exportFor(email), clearCurrent(socket), api }`.
- Action functions are internal and take `(email, payload)`. They're exposed for tests as `service.actions.<name>`. Each throws `{ message, statusCode }` through a `fail()` like `dm.js`. The actions:
  - `create({ name }) -> { channel }`
  - `invite({ channelId, username }) -> { inviteId }`
  - `inviteSearch({ channelId, query }) -> { results: [{ username, available, reason }] }`, at most 10
  - `cancelInvite({ inviteId })`
  - `respond({ inviteId, accept })`
  - `remove({ channelId, username })`
  - `setManager({ channelId, username, manager })`
  - `update({ channelId, name?, topic?, permissions? })`
  - `leave({ channelId })`
  - `destroy({ channelId })`
  - `members({ channelId }) -> { members, invites, rank, permissions }`
- `canDo(channel, rank, perm)` is true when the rank is `creator` or `manager`, or when the channel's `<perm>Perm` is `'everyone'`.
- `leave` and `removeEverywhere` share one internal `depart(channelId, email, reason)`. It handles creator succession and deletes the channel when it's empty. It posts the system line for `left`, `removed` or `banned`, makes the departed user's sockets leave `pc:<id>`, emits `pcRemoved { channelId }` to them, and emits `pcList` to everyone affected.
- `respond` with `accept: true` makes every socket of the invitee join `pc:<id>`, then emits `pcList` to the invitee and `pcMembers`-changed state to members. Any successful `respond` emits `pcList` to the invitee and the inviter.
- System lines are messages with `payload.system = true` and `payload.text` set to:
  - `"<actor> invited <user>"`
  - `"<user> joined"`
  - `"<actor> removed <user>"`
  - `"<user> left"`
  - `"<user> is now a manager"`
  - `"<user> is no longer a manager"`
  - `"<actor> renamed the channel to <name>"`
  - `"<user> is now the creator"`

- [ ] **Step 1: Write the failing tests.** `makeService()` builds the service over an in-memory store, a fake `io` (`{ sockets: { sockets: new Map() }, to: () => ({ emit() {} }) }`) and stub deps. Tests:

```js
test("create enforces name rule and 5/20 limits", () => {
  // invalid "Bad Name!" -> 400; sixth for role user -> 403 "you can have up to 5 private channels"; sixth for mod succeeds
});
test("invite requires permission", () => {
  // member with invite_perm managers -> 403; after update permissions.invite = 'everyone' -> succeeds
});
test("invite refuses blocks against any member, bans and opt-outs with generic reasons", () => {
  // hasBlock(memberC, invitee) -> message "unavailable"; banned -> "unavailable"; allowsInvites false -> "doesn't accept invites"
});
test("invite resolves usernames case-insensitively", () => { /* invite "MIA" invites mia@x */ });
test("invite enforces 50 seats and 10 pending per inviter", () => {});
test("respond accept seats the invitee and posts '<user> joined'", () => {});
test("manager cannot remove a manager; creator can after demoting", () => {});
test("only creator can setManager and destroy", () => {});
test("creator leaving hands over to oldest manager and posts '<user> is now the creator'", () => {});
test("last member leaving deletes the channel", () => {});
test("inviteSearch marks unavailable users without saying why beyond the generic reasons", () => {});
```

- [ ] **Step 2: Run the tests and confirm they fail.** Run `node --test private-channels.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement the service actions and `depart`.** Also add the `allowChannelInvites` setting in `db.js`.

- [ ] **Step 4: Run the tests.** Run `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** Run `git commit -am "feat(private): add membership, permissions and invites"`, adding the test file if it's untracked.

---

### Task 3: Messages, reactions, pins, reads and safe delivery

**Files:**
- Modify: `server/private-channels.js`
- Test: `server/private-channels.test.js`

**Interfaces:**
- Actions:
  - `open({ channelId }) -> { channel, rank, messages, pins }`. It calls `deps.leaveChannel(socket)` and `deps.stopDmTyping(socket)`, sets `socket.currentDm = null` and `socket.currentPrivate = channelId`, and marks the channel read up to its latest message.
  - `send({ channelId, text, image, replyTo }, { via } = {}) -> { messageId }`
  - `edit({ messageId, text })`, own messages only
  - `del({ messageId })`, own messages, or any message when the actor is a manager or the creator
  - `pin({ messageId, pinned })`, needs `pin_perm`
  - `react({ messageId, emoji })`
  - `read({ channelId, time })`
  - `typing({ channelId, typing })`
- A public message has the same fields `renderMessage()` reads for channel messages (`id`, `username`, `text`, `image`, `time` as ISO, `color`, `avatar`, `isToken`, `verified`, `redVerified`, `mentions`, `replyTo`, `editedAt`, `pinned`, `reactions`, `system`, `via`), plus `privateChannelId` and `mine`. `replyTo` is resolved only when the reply is in the same channel. Authors the viewer has blocked are masked the way `dm.js` `publicMessage` masks them.
- `mentions` holds `@names` that resolve to current members.
- Server-to-client events:
  - `pcMessage`
  - `pcMessageEdited { privateChannelId, messageId, text, editedAt }`
  - `pcMessageDeleted { privateChannelId, messageId }`
  - `pcReactions { privateChannelId, messageId, reactions }`
  - `pcPins { privateChannelId, pins }`
  - `pcTyping { privateChannelId, username, typing }`
  - `pcList { channels: [{ id, name, topic, rank, unread }], invites: [{ id, channelId, channelName, inviter }] }`
- `emitMember(email, event, payload)` sends only to sockets where all of these hold:
  - `getSession(socket.appSessionId)?.email === email`
  - `!isBanned(email)` and `sessionAllowed(session)`
  - `store.getMember(channelId, email)` is non-null

  Every private emit goes through it, or through a loop over `store.listMembers(channelId)` that calls it.

- [ ] **Step 1: Write the failing tests.**

```js
test("send applies postingError, validateContent and cooldown", () => {
  // postingError returns "chat is currently muted" -> 403 with that message
});
test("send rejects replyTo from another channel", () => { /* 400 "reply must be in this channel" */ });
test("react/edit/pin/delete reject message ids from a channel the actor is not in", () => { /* 404 */ });
test("manager can delete others' messages, member cannot", () => {});
test("pin requires pin_perm", () => {});
test("non-members and revoked sessions receive nothing", () => {
  // fake sockets: member with valid session, member with getSession -> null, non-member staff
  // after send, only the first socket's emit spy saw pcMessage
});
test("removed member's socket leaves room and gets pcRemoved", () => {
  // socket.leave called with "pc:c1", emit("pcRemoved", { channelId: "c1" }), currentPrivate === null
});
test("mentions include only members", () => {});
test("unread increments for members not viewing and resets on open", () => {});
```

- [ ] **Step 2: Run the tests and confirm they fail.** Run `node --test private-channels.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement the message actions, `emitMember` and `attach(socket)`.** `attach` registers `pcCreate`, `pcOpen`, `pcSend`, `pcEdit`, `pcDelete`, `pcPin`, `pcReact`, `pcRead`, `pcTyping`, `pcInvite`, `pcInviteSearch`, `pcInviteCancel`, `pcInviteRespond`, `pcRemove`, `pcSetManager`, `pcUpdate`, `pcLeave`, `pcDestroy` and `pcMembers`. Each uses the ack wrapper pattern from `dm.js` `attach`: session recheck, object payload, a `checkRateLimit(email, "pc-action", 150, 60_000)` check, and `{ success, ...result }` or `{ success: false, error }`. It also implements `joinRooms(socket)`, which joins `pc:<id>` for each `store.channelIdsOf(email)` and emits `pcList`.

- [ ] **Step 4: Run the tests.** Run `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** Run `git commit -am "feat(private): add private channel messaging"`

---

### Task 4: Reports and export

**Files:**
- Modify: `server/db.js:174-187`. Add a second rebuild guarded by `!reportsSchema.includes("'private_message'")`, which replaces `'dm_message'` with `'dm_message', 'private_message'` and uses the temp table `reports_pc_migration`. Read the schema again after the DM rebuild.
- Modify: `server/private-channels.js` (`reportEvidence`, `exportFor`)
- Modify: `server/server.js:3631-3650` (`/reports` POST) and the `/me/export` handler at line 3159
- Modify: `app/reports.js`
- Test: `server/private-channels.test.js`

**Interfaces:**
- `reportEvidence(user, messageId) -> { targetKey, targetEmail, targetUsername, snapshot }`. The snapshot is `{ messageId, authorUsername, text, image, time, channelName }`, with no context array and no channel id. The reporter must be a member, and the message can't be their own (`400 "you cannot report your own message"`) or a system line.
- `/reports` accepts `payload.privateMessageId`. Add `"privateMessageId"` to the `targets` filter and make `target_type` `"private_message"`. Keep the Clerk session recheck the `dm_message` branch does.
- `exportFor(email) -> { privateChannels: [{ name, rank }], privateMessages: [{ id, channelName, sentAt, text, image }] }`. It includes the user's own messages only. The result is merged into the `/me/export` JSON.
- `app/reports.js` shows `private_message` as "private channel message" with `channelName` as plain text and no link.

- [ ] **Step 1: Write the failing tests.**

```js
test("reportEvidence returns only the reported message", () => {
  // three messages in channel; snapshot has no context key and equals { messageId, authorUsername, text, image, time, channelName }
});
test("reportEvidence refuses non-members", () => { /* 404 */ });
test("exportFor excludes other members' messages", () => {});
test("reports table accepts private_message", async () => {
  // DB_PATH=":memory:" import of db.js, then insert a report with target_type 'private_message' succeeds
});
```

- [ ] **Step 2: Run the tests and confirm they fail.** Run `node --test private-channels.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the migration, `reportEvidence`, `exportFor`, the `/reports` branch, the export merge and the `reports.js` label.

- [ ] **Step 4: Run the tests.** Run `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** Run `git commit -am "feat(private): add private message reports and export"`

---

### Task 5: Wire the service into server.js and MCP

**Files:**
- Modify: `server/server.js`:
  - import, and construct `privateChannels` after `directMessages` (around line 1888)
  - `leaveChannel` dep and `switchChannel` handler (line 2643): call `privateChannels.clearCurrent(socket)`
  - connection handler near `directMessages.attach(socket)` (line 2193): `privateChannels.attach(socket); privateChannels.joinRooms(socket);`
  - `banUser` (line 1486): `privateChannels.removeEverywhere(targetEmail)`
  - `/me/delete` (line 3179), after the Clerk delete succeeds: `privateChannels.removeEverywhere(email)`
  - `blockChanged`: re-emit open private history for the blocker
- Modify: `server/mcp.js` to add tools after `send_direct_message` (line 341), and add data hooks in the `createMcpService` call
- Test: `server/private-channels.test.js`

**Interfaces:**
- `clearCurrent(socket)` stops private typing, then sets `socket.currentPrivate = null`.
- The DM service's `leaveChannel` dep must also call `privateChannels.clearCurrent(socket)`. Opening a DM clears the private view this way.
- `api`:
  - `list(email)` returns the `pcList` channels
  - `history(email, channelId)` returns public messages
  - `send(email, { channelId, text, replyTo }, { via: "mcp" })`
- MCP tools:
  - `list_private_channels` (read-only, no input)
  - `read_private_channel` (`{ channel_id }`, read-only)
  - `send_private_message` (`{ channel_id, text (1..2000), reply_to_message_id? }`, writes)

  Each calls `data.<name>(ctx.email, ...)`, which maps to `privateChannels.api`. None of the staff tools (`list_reports`, `get_report` and the rest) change, because report snapshots already carry the allowed data.
- `deps.audit(email, "private.create" | "private.delete", channelId)` writes an `action_logs` row with `target: channelId` and `details: {}`.

- [ ] **Step 1: Write the failing test.**

```js
test("clearCurrent and open are mutually exclusive with public and DM views", () => {
  // open() calls leaveChannel and stopDmTyping, sets currentDm null; clearCurrent sets currentPrivate null
});
test("removeEverywhere runs depart for every channel", () => {});
```

- [ ] **Step 2: Run the tests and confirm they fail.** Run `node --test private-channels.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the wiring and the MCP tools.

- [ ] **Step 4: Run the tests and boot the server.** Run `node --test` and expect PASS. Then run `npm run dev` from `server/`. Expected: it boots with no errors, and the existing `chat.db` migrates. Check that `sqlite3 chat.db ".schema pc_channels"` shows the table.

- [ ] **Step 5: Commit.** Run `git commit -am "feat(private): wire private channels into server and MCP"`

---

### Task 6: Sidebar, invites and private message view

**Files:**
- Modify: `app/app.js`:
  - `renderChannels()` (line 2999) and `switchChannel()`
  - socket listeners
  - `renderMessage()` callers
  - the muted channels settings (line 715)
- Modify: `app/index.html:602-606`
- Modify: `app/style.css`

**Interfaces:**
- Consumes the Task 3 events and acks.
- Client state:
  - `privateChannels` (from `pcList`)
  - `privateInvites`
  - `currentPrivate` (an id or null)
- `renderChannels()` shows one list:
  - public names first in their current order, then private channels sorted by name
  - private rows get `<i class="ti ti-lock">` before the name and an unread badge when `unread > 0`
  - an `invites` header and invite rows with join and decline buttons appear under the list when there are any
  - a `+ new private channel` button sits beside `+ new channel`, visible to everyone
- `switchPrivate(id)` does the same resets as `switchChannel`, then emits `pcOpen` and renders `messages` with `renderMessage()`. The header shows the lock, the name, the topic and the gear button (`#channel-settings-btn`).
- `pcMessage` for the open channel calls `renderMessage`. For any other channel it bumps the unread count. When the current user is in `mentions` and `mutedChannels` doesn't have `pc:<id>`, it plays the existing mention sound and notification.
- Edit, delete, pin, react and reply in the private view emit the `pc*` events, not the public ones. Branch on `currentPrivate` where the public handlers emit.
- `pcRemoved` for the open channel switches to `main` and shows a toast ("you're no longer in <name>").
- The muted channels list in settings includes private channels, keyed as `pc:<id>`.

- [ ] **Step 1: Implement** the list, invites, view and unread handling.

- [ ] **Step 2: Verify in the browser** with two signed-in accounts against `npm run dev`:
  - A creates `friends` and invites B.
  - B sees the invite row, joins, and sees the lock row.
  - A posts, and B's badge counts up while B is in `main`.
  - B opens the channel, and the badge clears.
  - Edit, delete, react, pin and reply all work.
  - A third account C never sees the channel in the list. Its `/channels` response and its search results never show it either.

- [ ] **Step 3: Commit.** Run `git commit -am "feat(private): add private channels to sidebar with invites and unread badges"`

---

### Task 7: Tabbed settings modal and invite dialog

**Files:**
- Modify: `app/index.html`, adding a `#pc-settings` modal with three tab buttons and three panels, and a `#pc-invite` dialog
- Modify: `app/app.js`
- Modify: `app/style.css`
- Modify: `app/index.html` settings privacy section, adding an "allow channel invites" checkbox wired to the existing settings save path with `allowChannelInvites`

**Interfaces:**
- Consumes the `pcMembers`, `pcInviteSearch`, `pcInvite`, `pcInviteCancel`, `pcRemove`, `pcSetManager`, `pcUpdate`, `pcLeave` and `pcDestroy` acks.
- **Members tab:**
  - `+ invite people` button, shown when `canDo(invite)`
  - the member list with `creator` and `manager` tags
  - creator actions: make manager and remove manager on non-creators, and remove on anyone
  - manager actions: remove, on plain members only
  - pending invites showing "invited by <name>", with cancel for managers and for the inviter
  - plain members see a read-only list
- **Permissions tab:** shown only to the creator and managers. Three rows (invite people, change topic, pin messages), each a managers/everyone segmented control that calls `pcUpdate { permissions }`.
- **Settings tab:**
  - name and topic inputs with save, editable when the rank is creator or manager (name) or `canDo(topic)` is true (topic)
  - a danger zone with leave for everyone and delete for the creator only, each confirmed through `showModal`
  - the leave confirmation names the successor when the user is the creator
- **Invite dialog:** a search input that debounces `pcInviteSearch`. Result rows show `invite`, or the `reason` text when the person isn't available.

- [ ] **Step 1: Implement** the modal, the dialog and the settings toggle, following the existing settings modal and tab styles.

- [ ] **Step 2: Verify in the browser** with three accounts:
  - With invite set to "managers", a plain member has no invite button. With "everyone", they do.
  - A manager can't remove another manager.
  - When the creator leaves, the oldest manager becomes creator and the channel shows the system line.
  - When the last member leaves, the channel disappears for everyone.
  - With "allow channel invites" off, search shows "doesn't accept invites".
  - A block between the invitee and any member shows "unavailable".

- [ ] **Step 3: Commit.** Run `git commit -am "feat(private): add tabbed private channel settings and invite dialog"`

---

### Task 8: Docs, privacy policy and staff-privacy pass

**Files:**
- Modify: `docs/API.md`, adding the `pc*` socket events, `privateMessageId` on `/reports`, and the export fields
- Modify: `app/privacy.html`: private channels are hidden from staff except reported messages, and they aren't end-to-end encrypted
- Modify: `server/private-channels.test.js`

- [ ] **Step 1: Write the staff-privacy test.**

```js
test("no public query returns private content", async () => {
  // with DB_PATH=":memory:", import db.js, add a private message via pcStore,
  // assert searchMessages(text) is empty, getHistory("main") has no match, listChannels() has no private name
});
```

- [ ] **Step 2: Run the tests.** Run `node --test`. Expected: PASS.

- [ ] **Step 3: Check staff can't see in** by signing in as an admin who isn't a member:
  - `/admin/logs` shows only `private.create` and `private.delete` with ids.
  - `/admin/reports` shows a reported private message with the channel name and no link.
  - MCP `search_messages` and `read_channel` return nothing private.

- [ ] **Step 4: Commit.** Run `git commit -am "docs: document private channels"`
