# Usernames and Display Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split each account's name into a free display name (the existing `usernames` table) and a unique, Clerk-backed username/handle (new `handles` table), and route every lookup through the handle.

**Architecture:** A pure `server/handles.js` holds the rules. `db.js` adds the table, the seed migration and the accessors. `server.js` owns the shared `setHandleAs` action, which writes to Clerk first, along with Clerk sync on login and webhook. The DM, private-channel and MCP services receive `getEmailByHandle` instead of `getEmailByUsername`. Wire payloads keep `username` as the display name and add `handle`.

**Tech Stack:** Node ESM, better-sqlite3, Socket.IO, `@clerk/backend`, node:test, plain browser JS.

**Spec:** `docs/superpowers/specs/2026-11-30-usernames-and-display-names-design.md`

## Global Constraints

- Handle regex: `^[a-z0-9_-]{4,20}$`. Input is lowercased and a leading `@` is stripped before validation.
- Display name rules are unchanged (`isValidUsername`) and there is **no** uniqueness check.
- The cooldown is 7 days (`7 * 24 * 60 * 60 * 1000`). It's skipped for staff/admin changes, for Clerk-originated changes, and for confirming a seeded handle unchanged.
- No code comments. `server/` uses 2-space indent and double quotes. `app/` scripts use 4-space indent, single quotes and no semicolons where the file already does.
- Migrations: a new table goes in the `CREATE TABLE IF NOT EXISTS` block, and existing `CREATE TABLE`s are never edited.
- Commits: Conventional Commit subject only, with no body or trailer. Never push.

## Review Focus

- A handle typed in a different case or with `@` (`/whois @Emma`) must resolve. Task 1 tests `normalizeHandle`, and Task 3 uses it in every lookup.
- An existing user whose current name is 1–3 characters or all symbols must still get a valid handle. Task 1 tests `deriveHandle("ab")` and `deriveHandle("!!")`.
- Two existing users whose names normalise to the same handle (`Emma` and `emma-`) must both get unique handles, with the older row keeping the clean one. Task 2 tests this.
- If Clerk rejects a handle change, the local handle must not change. Task 3 saves only after `clerk.users.updateUser` resolves.
- A deleted account must free its handle. Task 2 tests `deleteUserData`.

---

### Task 1: Handle rules module

**Files:**
- Create: `server/handles.js`
- Test: `server/handles.test.js`

**Interfaces:**
- Produces:
  - `HANDLE_COOLDOWN_MS`
  - `normalizeHandle(input) -> string`: string-coerce, trim, strip one leading `@`, lowercase
  - `isValidHandle(handle) -> boolean`
  - `deriveHandle(name, isTaken: (h) => boolean) -> string`
  - `clerkHandleAction({ clerkHandle, email, holder }) -> "none" | "same" | "take" | "reassign" | "conflict"`

`holder` is `{ email, confirmed }` or `null` for whoever holds `clerkHandle` locally. The outcomes:

- `none`: `clerkHandle` is empty or invalid.
- `same`: the holder is this email.
- `take`: there is no holder.
- `reassign`: the holder is another email with `confirmed` set to 0.
- `conflict`: the holder is another email that has confirmed it.

- [ ] **Step 1: Write failing tests**

```js
test("normalizeHandle strips @ and lowercases", () => assert.equal(normalizeHandle(" @Emma_1 "), "emma_1"));
test("isValidHandle", () => {
  for (const ok of ["emma", "a_b-c", "x".repeat(20)]) assert.ok(isValidHandle(ok));
  for (const bad of ["abc", "x".repeat(21), "em.ma", "Emma", "em ma", ""]) assert.ok(!isValidHandle(bad));
});
test("deriveHandle maps spaces and drops symbols", () => assert.equal(deriveHandle("Cool Cat-99!", () => false), "cool_cat-99"));
test("deriveHandle pads short names", () => {
  assert.equal(deriveHandle("ab", () => false), "user_ab");
  assert.equal(deriveHandle("!!", () => false), "user");
});
test("deriveHandle suffixes collisions within 20", () => {
  const taken = new Set(["emma", "emma2"]);
  assert.equal(deriveHandle("Emma", h => taken.has(h)), "emma3");
  const long = "a".repeat(20);
  assert.equal(deriveHandle(long, h => h === long), "a".repeat(19) + "2");
});
test("clerkHandleAction", () => {
  assert.equal(clerkHandleAction({ clerkHandle: null, email: "a", holder: null }), "none");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: { email: "a", confirmed: 1 } }), "same");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: null }), "take");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: { email: "b", confirmed: 0 } }), "reassign");
  assert.equal(clerkHandleAction({ clerkHandle: "emma", email: "a", holder: { email: "b", confirmed: 1 } }), "conflict");
});
```

Note that `"user"` is exactly 4 characters, so it's valid. When `"user"` is taken, the suffix rule gives `user2`.

- [ ] **Step 2:** Run `node --test handles.test.js` from `server/`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `server/handles.js`.** `deriveHandle` works like this:
  1. lowercase
  2. turn spaces into `_`
  3. drop `[^a-z0-9_-]`
  4. collapse `[_-]{2,}` into its first character
  5. trim `[_-]` from both ends
  6. cut to 20
  7. if the result is shorter than 4, use `user_` plus it, or `user` when it's empty
  8. while the candidate is taken, use `base.slice(0, 20 - String(n).length) + n` with `n` starting at 2
- [ ] **Step 4:** Run `node --test handles.test.js`. Expected: PASS.
- [ ] **Step 5:** `git add server/handles.js server/handles.test.js && git commit -m "feat(handles): add username rules"`

### Task 2: handles table, seed and accessors

**Files:**
- Modify: `server/db.js`: add the schema block next to `usernames` (~line 63), the statements next to `getStoredUsername` (~line 501), the API next to `saveUsername` (~line 980), `mapMessageRow` (~line 672) and `deleteUserData` (~line 1866)
- Test: `server/handles-db.test.js` (`DB_PATH=":memory:"`, as `profile-db.test.js` does)

**Interfaces:**
- Consumes: `deriveHandle` and `normalizeHandle` from Task 1
- Produces:
  - `getHandle(email) -> string|null`
  - `getHandleRecord(email) -> { handle, changedAt, confirmed } | null`
  - `getEmailByHandle(input) -> string|null`, which normalises its input
  - `getHandleHolder(handle) -> { email, confirmed } | null`
  - `isHandleTaken(handle, exceptEmail) -> boolean`
  - `saveHandle(email, handle, { confirmed, changedAt })`, an upsert where `changedAt` is kept when it's `undefined`
  - `ensureHandle(email, name) -> string`, which derives and saves an unconfirmed handle when the account has none
  - `seedHandles() -> number`, which returns how many rows it seeded
  - `searchHandles(query, limit) -> [{ handle, username, email }]`

`searchHandles` does a LIKE on the handle or the display name. The `usernames` functions keep their names, and `isUsernameTaken` is removed.

Schema:

```sql
CREATE TABLE IF NOT EXISTS handles (
  email TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  changed_at INTEGER,
  confirmed INTEGER NOT NULL DEFAULT 0
);
```

`seedHandles()` runs in one transaction over `SELECT u.email, u.username FROM usernames u LEFT JOIN handles h ON h.email = u.email WHERE h.email IS NULL ORDER BY u.rowid`. Call it once after the migrations.

- [ ] **Step 1: Write failing tests**

```js
test("seedHandles gives unique handles, oldest keeps the clean one, idempotent", () => {
  db.saveUsername("old@x", "Emma"); db.saveUsername("new@x", "emma-"); db.saveUsername("sp@x", "Cool Cat");
  db.seedHandles();
  assert.equal(db.getHandle("old@x"), "emma");
  assert.equal(db.getHandle("new@x"), "emma2");
  assert.equal(db.getHandle("sp@x"), "cool_cat");
  assert.equal(db.getHandleRecord("old@x").confirmed, 0);
  assert.equal(db.seedHandles(), 0);
});
test("display names may repeat", () => {
  db.saveUsername("d1@x", "Same"); db.saveUsername("d2@x", "Same");
  assert.equal(db.getStoredUsername("d2@x"), "Same");
});
test("handle lookups are case-insensitive", () => {
  db.saveHandle("c@x", "casey", { confirmed: 1, changedAt: 1 });
  assert.equal(db.getEmailByHandle("@CASEY"), "c@x");
  assert.ok(db.isHandleTaken("Casey", "other@x"));
  assert.ok(!db.isHandleTaken("casey", "c@x"));
});
test("current display name replaces stored message name", () => {
  db.saveUsername("m@x", "Before");
  db.saveHandle("m@x", "mmmm", { confirmed: 1 });
  db.saveMessage({ id: "msg1", username: "Before", text: "hi", ownerEmail: "m@x", time: new Date().toISOString(), channel: "main" });
  db.saveUsername("m@x", "After");
  const message = db.getMessageById("msg1");
  assert.equal(message.username, "After");
  assert.equal(message.handle, "mmmm");
});
test("deleteUserData frees the handle", () => {
  db.saveHandle("gone@x", "goner", { confirmed: 1 });
  db.deleteUserData("gone@x");
  assert.equal(db.getEmailByHandle("goner"), null);
});
```

Before running these, check the real names and payload shape of the message save and fetch exports in `db.js`, and adjust the fourth test to match.

- [ ] **Step 2:** Run `node --test handles-db.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `mapMessageRow`: when `row.owner_email` is set and `!row.system`, use `username: getStoredUsername(owner) ?? row.username` and `handle: getHandle(owner)`. Otherwise use `handle: null`.
  - Apply the same treatment to `replyTo.username` and `replyTo.handle`, using `reply_owner_email`, which you'll need to select as `r.owner_email AS reply_owner_email` in all three statements.
  - Add `"handles"` to the delete list in `deleteUserData`.
- [ ] **Step 4:** Run `node --test`. Expected: all PASS.
- [ ] **Step 5:** `git add server/db.js server/handles-db.test.js && git commit -m "feat(db): add handles table and seed from usernames"`

### Task 3: Server handle flow, Clerk sync, commands and mentions

**Files:**
- Modify: `server/server.js`. The approximate locations:
  - imports: ~88
  - `isValidUsername` and `usernameTaken`: 974 and 1789
  - `renameUser`: 1454
  - `findSocketByUsername`: 1804
  - `userIdentity`: 1892
  - `mentionsFor`: 1315
  - commands: 380–700
  - `/clerk-login`: 3103
  - `buildAdminUserList`: 1137
  - admin lookups: 2489, 3780, 4597–4622
  - socket connect and `setUsername`: 2560
  - `/clerk-webhook`: ~5260

**Interfaces:**
- Consumes: Tasks 1–2
- Produces, for Tasks 4–5:
  - `setHandleAs(email, input, { force = false, source = "user" }) -> Promise<string>`, which throws `actionError`
  - `findSocketByHandle(handle)`
  - `userIdentity(email)` now includes `handle`
  - socket fields `socket.handle` and `socket.handleConfirmed`
  - socket events: in `setHandle(handle)`; out `savedHandle({ handle, confirmed })`, `handleSaved(handle)` and `handleTaken(handle)`
  - user-list entries gain `handle`
  - commands `/nick` (display name) and `/username` (handle)

- [ ] **Step 1: Write `setHandleAs`.** It does the following in order:
  1. Run `normalizeHandle` and then `isValidHandle`. If that fails, throw a 400 with "usernames are 4-20 characters: a-z, 0-9, _ or -".
  2. If `isHandleTaken`, throw a 409 with `the username "${h}" is already taken`.
  3. Read `record = getHandleRecord(email)`. A first confirmation is `!record?.confirmed && record?.handle === h`.
  4. Unless `force` is set or this is a first confirmation, check `record?.changedAt && Date.now() - record.changedAt < HANDLE_COOLDOWN_MS`. If so, throw a 429 with "you can change your username again <date>".
  5. Resolve `clerkId` through the existing email → Clerk user lookup that the avatar code uses (~2540). If there is one, `await clerk.users.updateUser(clerkId, { username: h })`. On a Clerk error, throw a 409 that uses the first Clerk error `longMessage` when there is one.
  6. Call `saveHandle(email, h, { confirmed: 1, changedAt: firstConfirm ? record.changedAt ?? null : Date.now() })`.
  7. Update `socket.handle` and `handleConfirmed` on the user's sockets, emit `handleSaved`, `refreshDmProfiles()` and `emitAllUserLists()`.
  8. Return `h`.
- [ ] **Step 2: Remove `usernameTaken` and the uniqueness check from `renameUser` and the socket `setUsername`.** Keep the `pending` and `isValidUsername` checks. Add the socket event `setHandle`, which calls `setHandleAs` and on error emits `commandError(message, "error")`, plus `handleTaken` when the status is 409.
- [ ] **Step 3: Handle connect and login.**
  - On connect, where `savedUsername` is emitted, call `ensureHandle(email, name)` when a display name exists. Set `socket.handle` and `socket.handleConfirmed`, then emit `savedHandle`.
  - In `setUsername`, also run `ensureHandle` once the display name is saved, so new accounts get a seeded handle.
  - In `/clerk-login`, after `setRole`, apply `clerkHandleAction({ clerkHandle: normalizeHandle(user.username ?? ""), email, holder: getHandleHolder(...) })`:
    - `take` or `same`: `saveHandle(email, h, { confirmed: 1 })`
    - `reassign`: first `saveHandle(holder.email, deriveHandle(getStoredUsername(holder.email) ?? h, isTaken), { confirmed: 0 })`, then take it
    - `conflict`: `console.warn` and leave the handle alone
- [ ] **Step 4: Handle `user.updated` in the webhook.** Resolve the primary email the same way the login code does. If `normalizeHandle(data.username)` is valid and differs from `getHandle(email)`, apply the same action. On `take` or `reassign`, save with `{ confirmed: 1, changedAt: Date.now() }`, update the user's sockets and call `emitAllUserLists()`.
- [ ] **Step 5: Replace person lookups.**
  - Every `getEmailByUsername` and `findSocketByUsername` becomes `getEmailByHandle` or `findSocketByHandle`. That covers the commands, the admin routes at 2489, 3780 and 4597–4622, and the services' deps.
  - `findSocketByHandle` compares `s.handle === normalizeHandle(name)`.
  - `/whois` prints `${displayName} (@${handle})`.
  - Add a `/username` command with `minRole: "user"` that calls `setHandleAs`.
  - `buildUserList` and `buildAdminUserList` entries gain `handle: getHandle(email)`, and admin search also matches the handle.
- [ ] **Step 6: Mentions.** `mentionsFor` collects the `.handle` of the sockets in the room, matches `/@([a-zA-Z0-9_-]+)/g`, compares with `normalizeHandle` and returns handles.
- [ ] **Step 7:** Run `node --test`. Expected: all PASS. Then run `node -e "import('./server.js')"` with no env, or `npm run dev` briefly, to confirm the file parses. Expected: no SyntaxError.
- [ ] **Step 8:** `git add server/server.js && git commit -m "feat(server): use handles for lookups and sync them with clerk"`

### Task 4: DM, private channels and MCP

**Files:**
- Modify: `server/dm.js`, `server/private-channels.js`, `server/mcp.js`, `server/server.js` (the deps wiring at 1900–2070)
- Test: `server/private-channels.test.js`

**Interfaces:**
- Consumes: `getEmailByHandle`, `searchHandles` and `identity(email).handle` from Tasks 2–3
- Produces: the services take `getEmailByHandle`, and the dep `getEmailByUsername` is removed. Payload fields that identify a person (`payload.username` in DM open/send and in pc invite/remove/manager) now hold a handle. Response objects that describe a person add `handle` next to `username`.

- [ ] **Step 1:** Update `private-channels.test.js` fakes so `getEmailByHandle` replaces `getEmailByUsername` and `identity()` returns `handle`. Add a test that inviting `"@Bob"` resolves to bob's email and that the member list entries carry `handle`. Run `node --test private-channels.test.js`. Expected: FAIL.
- [ ] **Step 2: Update `private-channels.js`.**
  - `account()` uses `getEmailByHandle`.
  - The member and invite lists add `handle`.
  - Mention resolution (~618) matches member handles and adds them to `names`.
  - Search (~461) uses `searchHandles` and returns `{ username, handle, available, reason }`.
  - Messages in views use the current display name: `username: system ? message.username : identity(ownerEmail).username` plus `handle`.
- [ ] **Step 3: Update `dm.js`.** Lookups use `getEmailByHandle`. The peer object and message views add `handle` and use `identity(ownerEmail).username` for the author.
- [ ] **Step 4: Update `mcp.js`.**
  - The `username` arg description becomes "a chat™ username (handle), with or without @".
  - Change `emailForUsername` to `emailForHandle`.
  - `update_profile` gains `display_name: z.string().min(1).max(20).optional()`, and `username` (which now means the handle, `max(21)`) calls `setHandleAs(ctx.email, name)`.
  - The instructions string says `${displayName} (@${handle})`.
  - Profile and whoami results include `handle`.
- [ ] **Step 5:** Run `node --test`. Expected: all PASS.
- [ ] **Step 6:** `git add server/dm.js server/private-channels.js server/private-channels.test.js server/mcp.js server/server.js && git commit -m "feat: resolve dm, private channel and mcp targets by handle"`

### Task 5: Client and docs

**Files:**
- Modify:
  - `app/app.js`: the setup panel and `usernameTaken`/`savedUsername` (~3971), settings account (~1521), mention autocomplete and highlighting, the user list, profile open, DM open and private-channel invite calls
  - `app/profile.js`: lines 149, 202 and 256
  - `docs/COMMANDS.md`, `docs/API.md`
- Test: `server/profile-client.test.js` (existing)

**Interfaces:**
- Consumes: the socket events and fields from Tasks 3–4

- [ ] **Step 1: Profile handle line and self check.** The `profile-handle` line shows `@${data.handle}` followed by the existing extras. `isSelf` compares `data.handle` to `handlers.self`. Update `profile-client.test.js` expectations to match, then run it. Expected: PASS.
- [ ] **Step 2: Setup and confirmation.**
  - Keep `let handle` and `handleConfirmed` from `savedHandle`.
  - The first-login setup panel no longer re-prompts for a taken display name. Drop the display-name `usernameTaken` listener.
  - When `savedHandle.confirmed` is false, show the setup panel with the text "pick your username (used for @mentions, DMs and sign-in)", prefilled with the handle, and submit `setHandle`. `handleTaken` re-opens it with "that username is taken". `handleSaved` closes it.
- [ ] **Step 3: Settings account section.** It has separate "display name" (`setUsername`) and "username" (`setHandle`) fields. Server errors show through the existing `commandError` path.
- [ ] **Step 4: Mentions, lists and actions.**
  - Autocomplete matches either the display name or the handle, shows `Display @handle` and inserts `@handle `.
  - Self-mention highlighting tests `@${handle}` case-insensitively.
  - Profile, DM-open and private-channel invite/remove/manager calls send `user.handle`.
- [ ] **Step 5: Docs.**
  - `COMMANDS.md`: `/nick <display name>`, `/username <username>` (once a week), and every target is a username, `@` optional.
  - `API.md`:
    - new `handle` fields
    - socket events `setHandle`, `savedHandle`, `handleSaved` and `handleTaken`
    - the `/username` command
    - the MCP `display_name` arg
    - the `user.updated` webhook
    - a note that Clerk sign-up and sign-in with username require the dashboard toggles, with length 4–20
- [ ] **Step 6:** Run `node --test`. Expected: all PASS. Then start the dev server with `preview_start` and check that the page loads with no console errors.
- [ ] **Step 7:** `git add app/app.js app/profile.js server/profile-client.test.js docs/COMMANDS.md docs/API.md && git commit -m "feat(app): separate display name and username in the client"`
