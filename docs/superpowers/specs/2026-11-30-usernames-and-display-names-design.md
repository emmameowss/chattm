# Usernames and display names

## Why

Today one name per account (the `usernames` table) is both who you are and what everyone sees. Renaming changes your identity, the name must be unique, and names with spaces or hyphens can't be @mentioned because mentions only match `[a-zA-Z0-9_]`. Splitting the name in two lets people show whatever they like while commands, mentions, DMs, invites and MCP tools point at something stable.

## Terms

- **Display name**: what the current `usernames.username` holds. It is free text with today's rules (1–20 of letters, digits, spaces and hyphens) and **not unique**. It's shown on messages, the user list, profiles, typing indicators and system lines.
- **Username** (the handle in code): a new, unique, stable identifier, shown as `@handle`. It's used for @mentions, DMs, private channel invites and member actions, every slash command target, MCP tool arguments, admin user lookups and the profile handle line.

## Decisions (user)

- Display names are not unique, and the "name taken" re-prompt goes away for them.
- Usernames match `^[a-z0-9_-]{4,20}$`, which fits inside Clerk's username rules (Clerk forbids `.` and its default minimum is 4). They're stored lowercase, input is lowercased before validation, and they're unique. A username can change once every 7 days, and the old one is freed immediately. Staff changes through the admin API skip the cooldown.
- Migration seeds a username for every existing account from its current name. On the next login each existing user is asked once to confirm or change it.
- Messages show the sender's **current** display name, not the one they were sent with.
- Storage is a new `handles` table, and `usernames` becomes the display-name table.
- The username **is the Clerk username**. Clerk is its source of truth, like roles: Clerk sign-up collects it and Clerk sign-in accepts it.
- An existing user's seeded handle is written to Clerk only when they confirm it.
- A username changed directly in Clerk wins and is synced in. The 7-day cooldown only applies to changes made in chat™.

## Approaches considered

- **New `handles` table (chosen):** the change is additive and the handle's rules live in one place. `usernames` keeps its rows and just means "display name" from now on.
- **Columns on `usernames`:** a column named `username` would hold the display name beside a `handle` column, and SQLite can't add a `UNIQUE` column with `ALTER TABLE`, so it would need a separate index anyway.

## Data

```sql
CREATE TABLE IF NOT EXISTS handles (
  email TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  changed_at INTEGER,
  confirmed INTEGER NOT NULL DEFAULT 0
);
```

This is a new table, so it goes in the `CREATE TABLE IF NOT EXISTS` block, which doesn't violate the "no edits to existing CREATE TABLE" rule. The seed runs after it as a migration: for every `usernames` row without a `handles` row, it derives the handle with `deriveHandle(name, isTaken)` and inserts it with `confirmed = 0` and `changed_at = NULL`. Because it's idempotent, it runs on every start and also covers accounts that got a display name without a handle.

`deriveHandle`: lowercase the name, map spaces to `_`, drop anything else outside `[a-z0-9_-]`, collapse runs of `_` or `-`, trim `_` and `-` from the ends, and cut to 20. If the result is shorter than 4, prefix it with `user_` (`ab` becomes `user_ab`, and empty becomes `user`). On a collision it appends `2`, `3`, … and truncates the base so the whole stays within 20. Seeding goes through the rows in `rowid` order, so the oldest account keeps the clean handle. The function lives in a new pure module, `server/handles.js`, alongside `isValidHandle` and `normalizeHandle`, so it can be tested without a database.

db.js exports:

- `getHandle(email)`
- `getEmailByHandle(handle)`, which lowercases its input
- `isHandleTaken(handle, exceptEmail)`
- `saveHandle(email, handle, { confirmed, changedAt })`
- `getHandleRecord(email)`
- `searchHandles(query, limit)`, which matches on the handle or the display name and returns `{ handle, username, email }`
- the existing `getStoredUsername`, `saveUsername` and `searchUsernames`, which keep their names and now mean the display name

`isUsernameTaken` is dropped, along with server.js's `usernameTaken`. `deleteUserData` also deletes the `handles` row.

## Server

- `userIdentity(email)` gains `handle`. In wire payloads the field `username` stays the **display name** (on messages, the user list, DMs and private channels), and a new `handle` field sits beside it. Renaming the wire field across 5.8k lines of client code isn't worth the risk. This is the builder's call and is recorded here.
- Message rendering by current display name: history and live messages already carry `ownerEmail` on the server. When it sends history and new messages, the server fills in `username` from `getStoredUsername(ownerEmail)` (falling back to the stored value for system and deleted messages) and adds `handle`. The client never gets emails. The same applies to private-channel and DM messages and to reply previews.
- **Every person lookup** (`getEmailByUsername` callers in server.js, `dm.js`, `private-channels.js`, `mcp.js`, the admin routes and `findSocketByUsername`) goes through `getEmailByHandle`. Input may have a leading `@`, which is stripped. `findSocketByUsername` becomes `findSocketByHandle` and compares `socket.handle`.
- The socket gets `socket.handle` at connect, next to `socket.username`.
- `setUsername` keeps setting the display name (validation unchanged, no uniqueness). A new socket event, `setHandle`, validates, checks uniqueness and the cooldown, and saves with `confirmed = 1`. It replies with `handleSaved` or `commandError`. On a collision it also emits `handleTaken` so the prompt can re-ask. The first confirmation of a seeded handle, where the value is unchanged and `confirmed = 0`, doesn't count against the cooldown.
- On connect the server emits `savedHandle { handle, confirmed }` next to `savedUsername`.
- Mentions: `mentionsFor` matches `@([a-z0-9_-]+)` case-insensitively against the handles of sockets in the channel room, as today but by handle. Private-channel mentions match handles of members. Stored `mentions` hold handles.
- `/nick <name>` sets the display name. A new `/username <handle>` sets the handle. Every other command takes a handle.
- `/whois` shows the display name, `@handle` and the email (for staff, as today).
- `userRenamedSys` and `userRenamed` stay for display-name changes. A handle change only refreshes user lists.
- Admin: user search, role, colour, ban and the other lookups take a handle. User rows include `handle`. Audit `target_username` and report `target_username` keep storing the display name at the time, and report rows add nothing new.
- The shared action that sets the name (around server.js:1454) splits into `setDisplayName` and `setHandle` actions, which MCP and the socket handlers both call.

## Clerk

You turn on the two dashboard settings yourself: "Sign-up with username" and "Sign-in with username". You also set the username length to 4–20 there. `app/login.html` already mounts Clerk's prebuilt sign-in, which also handles sign-up, so it needs no changes for either flow.

- `/clerk-login`: if `clerkUser.username` is set, it becomes the handle with `confirmed = 1`, and `changed_at` stays as it was. If another account holds that handle unconfirmed, that account's handle is re-derived with a suffix, because Clerk's copy wins. If another account holds it confirmed, which only happens when the dev and prod Clerk instances disagree, the login keeps its local handle, stays unconfirmed, and logs a warning. If Clerk has no username, the local handle stays as it is (seeded or derived), unconfirmed.
- Changing the handle in chat™: the server validates it and checks the local uniqueness and the cooldown. It then calls `clerk.users.updateUser(clerkId, { username })` and only saves locally once Clerk accepts it. If Clerk rejects it as taken or invalid, the user gets `commandError` plus `handleTaken`. Accounts without a `clerkId` save locally only. The admin and MCP routes use the same shared `setHandle` action.
- Confirming a seeded handle goes through the same path, which is how existing users get a Clerk username and can then sign in with it.
- `/clerk-webhook` also handles `user.updated`. It looks up the account by the user's primary email and, if `username` changed, saves it with `confirmed = 1` and `changed_at = now`. It then updates `socket.handle` on that account's sockets and refreshes the user lists.
- New sign-ups whose Clerk username is required arrive with a confirmed handle, so the setup panel only asks for a display name.

## MCP

Tool arguments called `username` now take a handle, and their descriptions say "a chat™ username (handle), with or without @". `update_profile` gains `display_name` and keeps `username` for the handle, with the same cooldown. `whoami` and profile results include both. The instructions string names the user by display name and handle.

## Client

- First login: the setup panel asks for a display name (as today). It asks for a username, prefilled with `deriveHandle(displayName)`, only when the account has no confirmed handle. Display names are never rejected for being taken.
- Existing user with `confirmed = 0`: a one-time panel says "pick your username" and is prefilled with the seeded handle. Its confirm button sends `setHandle`.
- The settings account section has separate "display name" and "username" fields. The username field shows the cooldown error the server returns.
- Mention autocomplete matches on the display name or the handle, shows `Display name @handle`, and inserts `@handle `. Mention highlighting checks `@<own handle>`.
- User list and profile: the name shows the display name. The `profile-handle` line shows `@handle` (plus pronouns, as today). Profile opening, DM opening and private-channel invite and member actions send the handle.
- `isSelf` in `app/profile.js` compares handles.

## Docs

`docs/COMMANDS.md`: `/nick` is the display name, `/username` is new, and command targets are handles. `docs/API.md`: new and renamed fields and events, plus admin and MCP args.

## Tests

`server/handles.test.js` covers the Clerk sync decision, written as a pure function: Clerk username against the local holders, with the expected outcome. It also covers the validation, normalisation and derivation rules: collision suffixes, padding, truncation within 20, and unicode stripping. `server/handles-db.test.js` uses a temp `DB_PATH` (as `profile-db.test.js` does) to test that the seed migration gives every `usernames` row a unique handle and is idempotent, that `isHandleTaken` is case-insensitive, and that display names can repeat. Existing tests are updated wherever they pass usernames.

## Non-goals

- Reserved-handle lists, handle history and redirects from old handles.
- Profile URLs. None exist today, and this change doesn't add them.
- Rewriting the `messages.username` column. It stays as a fallback for system and deleted rows.

## Left to the builder

The exact layout of the setup and settings panels (match the current styles), the copy of error messages, and splitting the work into commits.
