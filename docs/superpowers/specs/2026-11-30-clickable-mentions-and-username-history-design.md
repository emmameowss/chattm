# Clickable mentions and username history

## Why

Handles are now the stable identity, but a mention is still plain text, and staff can't see what someone used to be called. Making mentions clickable gives handles a use in the chat itself. A history lets moderators follow someone who renamed, while renames stay private from everyone else.

## Decisions (user)

- Username history is visible to staff (mod+) only, in the admin user drawer.
- It records username changes only, not display names.
- Clicking a stale `@oldname`: staff are taken to whoever held it when the message was sent. Everyone else gets whoever holds it now, or the "unavailable" card if nobody does.

## Approaches

- **History table (chosen):** it can be searched by old handle, which the staff mention lookup needs.
- **JSON column on `handles`:** rejected because it can't be searched by old handle.

## Design

- Table `handle_history`: `id INTEGER PRIMARY KEY`, `email`, `old_handle`, `new_handle`, `changed_at`, and `source` (`user`, `clerk` or `reassigned`). There's an index on `old_handle`.
- A row is written whenever a saved handle differs from the previous one. A first save, or a confirmation with the same value, writes nothing. The source comes from the caller: `setHandleAs` passes `user`, the Clerk sync passes `clerk`, and the bumped account in the reassign path gets `reassigned`.
- `getHandleHistory(email)` returns the rows newest first.
- `getEmailByHandleAt(handle, time)` returns the email from the earliest history row with `old_handle = handle` and `changed_at > time`. If there's none, it falls back to the current holder.
- `deleteUserData` deletes the account's history rows.
- `getProfile(handle, at)`: when `at` is a number and the caller is mod+, the server resolves the email with `getEmailByHandleAt`. Everyone else resolves it with `getEmailByHandle`.
- The admin user-detail response gains `handleHistory: [{ oldHandle, newHandle, changedAt, source }]`. `app/users.js` shows it as a "username history" section in the account panel, with an empty-state line when there's nothing.
- Mentions: `functioninglinks(text, color, time)` renders `@handle` as a `span.mention` with `role="button"` and `tabindex="0"`. Click, Enter or Space opens `openProfileCard(handle, el, time)`, and `openProfileCard` forwards `at` to `getProfile` when the user is staff.

## Non-goals

- Public "previously known as" labels.
- Display-name history.
- Freezing who a stored mention pointed to.
