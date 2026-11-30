# Mention picker

## Why

Handles are now what you mention, but people know each other by display name and picture. A Slack-style picker lets you find someone by either and inserts the right `@handle`.

## Design (approved)

- Typing `@` followed by a prefix in the message box opens a popup above the composer.
- **Rows:** picture, display name with "(you)" for yourself, presence dot, muted `@handle`, and custom status emoji and text. The status is hidden once it has expired.
- **Candidates:** everyone you could mention where you're typing: the channel user list (online and recent offline), private-channel members, or the DM peer. People you've blocked are left out.
- **Matching:** a case-insensitive prefix of the handle or of any word in the display name. Up to 8 rows: handle matches first, then online before offline, then alphabetical. A bare `@` lists the first 8.
- **Keys:** ↑/↓ moves, Enter or Tab inserts `@handle `, Esc closes. Hover and click work too, and the input keeps focus.
- **Accessibility:** a `listbox` with `option` rows, and the input carries `aria-expanded`, `aria-controls` and `aria-activedescendant`.
- **Server:** no changes. The picker reuses the `userlist`, private-member and DM data. The grey ghost suggestion stays for commands and emoji only.

## Approaches

- **Popup listbox (chosen).**
- **Extending the ghost text:** rejected because it can only show one plain-text match.

## Plan

1. In `app/app.js`, replace `onlineUsernames` with `mentionCandidates` (full entries) and add `matchMentions(partial, limit)`. `findUserByPrefix` becomes a thin wrapper so command autocomplete keeps working.
2. Add the picker: open, close, render, move and insert functions, a branch in the input handler, a capture-phase keydown handler, and close on blur.
3. In `app/style.css`, add `#mention-picker` styles in the CSS rules format, placed like `#bottom-hints`.
4. Parse-check, run `node --test`, then commit `feat(app): slack-style mention picker`.
