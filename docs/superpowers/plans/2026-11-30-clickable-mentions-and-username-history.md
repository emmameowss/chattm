# Clickable Mentions and Username History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record every username change for staff, and make `@handle` mentions open profiles. Staff who click an old mention reach whoever held the handle when the message was sent.

**Architecture:** A `handle_history` table is written inside `saveHandle`. The server resolves `getProfile(handle, at)` through the history for mod+. The admin user drawer lists the history, and mentions become focusable buttons in the client.

**Tech Stack:** Node ESM, better-sqlite3, Socket.IO, node:test, plain browser JS.

**Spec:** `docs/superpowers/specs/2026-11-30-clickable-mentions-and-username-history-design.md`

## Global Constraints

- No code comments. Match each file's style.
- Migrations: a new table goes in the `CREATE TABLE IF NOT EXISTS` block.
- Commits: Conventional Commit subject only. Don't push.

## Review Focus

- A handle saved unchanged, or saved for the first time, must not create a history row. Task 1 tests this.
- A non-staff `getProfile(handle, at)` must ignore `at`, or the history leaks. Task 2 checks the role before using it.
- A mention of a handle nobody holds must not throw. `getProfile` returns `null`, and the card shows "unavailable".
- A handle that was renamed away and later taken by someone else: staff with an old message time reach the old holder, everyone else reaches the new one. Task 1 tests this.
- Keyboard users must be able to open a mention with Enter or Space. Task 3 handles this.

---

### Task 1: History table and lookups

**Files:** `server/db.js` and `server/handles-db.test.js`.

**Produces:**
- `saveHandle(email, handle, { confirmed, changedAt, source })`. `source` defaults to `"user"`.
- `getHandleHistory(email) -> [{ oldHandle, newHandle, changedAt, source }]`, newest first.
- `getEmailByHandleAt(handle, time) -> string | null`.

- [ ] **Step 1: Write the failing tests.**
  - Saving `alice@x` as `alpha` with `source: "user"` and then as `alpha` again gives an empty history.
  - Saving `alpha` and then `alpha2` with `source: "clerk"` gives `[{ oldHandle: "alpha", newHandle: "alpha2", source: "clerk" }]`.
  - After the rename at time T, `bob@x` takes `alpha`:
    - `getEmailByHandleAt("alpha", T - 1)` gives `alice@x`.
    - `getEmailByHandleAt("@ALPHA", T + 1)` gives `bob@x`.
  - `deleteUserData` empties the history.
- [ ] **Step 2:** Run `node --test handles-db.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Create the table `handle_history (id INTEGER PRIMARY KEY, email TEXT NOT NULL, old_handle TEXT NOT NULL, new_handle TEXT NOT NULL, changed_at INTEGER NOT NULL, source TEXT NOT NULL)` with an index on `old_handle`.
  - `saveHandle` reads the previous handle first. When the previous handle exists and differs, it inserts a row with `changed_at = changedAt ?? Date.now()`.
  - `getEmailByHandleAt`: `SELECT email FROM handle_history WHERE old_handle = ? AND changed_at > ? ORDER BY changed_at LIMIT 1`, falling back to `getEmailByHandle`.
  - Add `handle_history` to `deleteUserData`.
- [ ] **Step 4:** Run `node --test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(db): record username history`.

### Task 2: Server wiring

**Files:** `server/server.js`.

- [ ] **Step 1: Pass a source to every save.**
  - `setHandleAs` saves through `applyHandle` with `source: "user"`.
  - `syncClerkHandle` uses `source: "clerk"` for the taker and `"reassigned"` for the bumped holder.
  - `applyHandle` takes `source` and passes it on to `saveHandle`.
- [ ] **Step 2: Resolve old handles for staff.** The `getProfile(reqUsername, at)` handler does `const email = Number.isFinite(at) && ["mod", "admin", "owner"].includes(getRole(socket.userEmail)) ? getEmailByHandleAt(reqUsername, at) : getEmailByHandle(reqUsername)`.
- [ ] **Step 3: Return the history to admins.** The admin user-detail `result` gains `handleHistory: getHandleHistory(targetEmail)`.
- [ ] **Step 4:** Run `node --check server.js` and `node --test`. Expected: ok and PASS.
- [ ] **Step 5:** Commit `feat(server): resolve old mentions for staff and expose username history`.

### Task 3: Client and docs

**Files:** `app/app.js`, `app/users.js`, `app/style.css`, `docs/API.md`.

- [ ] **Step 1: Make mentions clickable.**
  - `functioninglinks(text, color, time)`, called with `data.time`, gives the mention span `role="button"`, `tabindex="0"` and `dataset.handle`.
  - Click, or keydown with Enter or Space (with `preventDefault` and `stopPropagation`), calls `openProfileCard(handle, span, time)`.
  - `openProfileCard(target, anchor, at)` stores `at` in `profileView` and emits `getProfile(target, at)`. Refreshes resend `profileView.at`.
  - The `profileData` match accepts any response while `profileView.at` is set, because the handle may differ.
- [ ] **Step 2: Style the mention.** `.mention` gets `cursor: pointer`, a `.mention:hover` rule with an underline, and a `.mention:focus-visible` outline, written in the CSS rules format.
- [ ] **Step 3: Show the history in the drawer.** In `users.js`, after "account details", add `section('username history', 'past usernames, visible to staff only.')`. It has one `field` per entry: label `@old → @new`, value `${formatDate(changedAt)} · ${source}`. With no entries it shows `'no username changes.'`.
- [ ] **Step 4: Update the docs.** `docs/API.md`: `getProfile(handle, at?)`, where `at` is used only for mod+ to resolve a past holder. The admin user detail gains `handleHistory`.
- [ ] **Step 5:** Run `node --test` and a parse check of `app.js`. Expected: PASS and parsed.
- [ ] **Step 6:** Commit `feat(app): clickable mentions and username history in admin`.
