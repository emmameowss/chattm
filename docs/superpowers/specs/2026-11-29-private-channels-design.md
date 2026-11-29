# Private channels

## Intent

chattm gets invite-only channels that sit in the sidebar beside the public ones. Two kinds of group use them: staff who want a room of their own, and regular users who want a space for their friends or a group. Either kind can create one.

The defining rule is privacy from staff. Moderators, admins and the owner have no way to read a private channel they aren't a member of. When a member reports a message, staff see the reported message only, never the conversation around it.

## Goals

- Any signed-in, unbanned user can create a private channel and invite people to it.
- Inside a channel there are three ranks: creator, manager, member.
- Messages in private channels support what public channel messages support: text, images, replies, edits, deletes, reactions and pins.
- Nothing outside a private channel exposes its messages, name or members to non-members, except the one-message report snapshot. That covers public history, search, `/me/export` (except the user's own messages), the admin panel, `action_logs` details, MCP staff tools and report views.

## Non-goals

- End-to-end encryption. Messages are stored in plain text in SQLite, like DMs. The privacy policy must say so.
- Invite links. Joining happens only through a direct invite that the invited person accepts.
- Staff override or an "audit view" into private channels.
- Turning a public channel into a private one, or the reverse.
- File attachments beyond what public channels allow. Images go through `/upload` and `allowedMediaDomains` as in public channels.

## Anti-goals

These would make the feature a failure even if it technically works:

- A private message reaches a non-member, staff included, through any route other than a report snapshot of that one message.
- A private channel's name or member list reaches a non-member through anything other than a report snapshot.
- Someone is added to a channel without accepting.
- A blocked user can reach the blocker through an invite.

## Decisions made

**Ranks**
- Each channel has one creator. Only the creator grants or revokes manager status.
- Managers can remove plain members. A manager can't remove another manager; the creator must demote them first.
- Managers can rename the channel and set its topic.
- Only the creator can delete the channel.

**Permissions.** Each permission is set to either "managers" or "everyone":
- invite people (default: managers)
- change topic (default: managers)
- pin messages (default: managers)

Managers can always delete other people's messages. This is not a setting.

**Invites**
- Invites are direct: pick a username, and the invitee accepts or declines.
- Pending invites stay until they're answered or cancelled. Managers can cancel any invite. A member can cancel the invites they sent.
- An invite fails, and the invite search shows the person as unavailable with the reason, when:
  - the invitee and any current member have blocked each other, in either direction, using the existing `dm_blocks` two-way check
  - the invitee has turned off invites in settings
  - the invitee is banned
  - the invitee is already a member or already invited
- The reasons shown are generic so nothing leaks: blocks and bans both show "unavailable". Only "doesn't accept invites" and "already a member" or "already invited" are spelled out. (builder's call)
- Staff get no special invite power.
- A block made after both people are already members removes no one. The blocker sees the other person's messages replaced the way public channels already do.

**Creator leaving**
- When the creator leaves or deletes their account, the oldest manager (by `promoted_at`) becomes creator.
- If there are no managers, the longest-standing member (by `joined_at`) becomes creator.
- When the last member leaves, the channel and all its messages are deleted.

**Limits**
- A user can create 5 private channels, or 20 for mod and above. The count is channels that still exist and that the user originally created, tracked in an `original_creator_email` column. Inherited channels don't count, and deleting a channel frees a slot. A demoted mod over the limit keeps their channels but can't create more until they're under it. (builder's call)
- A channel has at most 50 members, counting pending invites.
- A user can have at most 10 pending outgoing invites across all channels.
- Names follow the public rules (`^[a-z0-9-]{1,24}$`). They need not be unique. The internal ID is the key everywhere.

**Moderation**
- A ban removes the person from every private channel, using the same leave path as leaving voluntarily, so creator succession applies.
- A mute blocks posting in private channels too.
- The site-wide chat mute (`/admin/mutechat`, `chatMuted`) also stops users below mod from posting in private channels. It doesn't give staff any read access.
- Account deletion leaves every channel the same way.

**Reports**
- Members report a private message the usual way.
- Staff see a saved copy of that one message: author, text, image, time and the channel's display name. They get no link into the channel and no surrounding messages.

**MCP**
- A user's MCP client can list, read and post in private channels the user belongs to.
- Staff MCP tools get no private access.

**Notifications**
- Private channels track read position per member, like DMs.
- The sidebar shows an unread badge on each private channel.
- `@mentions` in a private channel alert only mentioned users who are members, and they respect the user's muted-channels setting.
- Every socket joins the room of every private channel its user belongs to when it connects. Live messages reach members even when that channel isn't open.

**System lines.** Short lines visible only to members:
- "lily invited mia"
- "mia joined"
- "lily removed sam"
- "sam left"
- "lily is now a manager"
- "lily renamed the channel to …"

**UI**
- One mixed sidebar list. Private channels sit among the public ones with a lock icon. Pending invites sit in a small "invites" section under the list, each with join and decline buttons.
- There's a "+ new private channel" control that anyone can use.
- A gear in the channel header opens a tabbed settings panel:
  - **members:** an invite button, the member list with rank tags, and pending invites showing who sent them. Creator and managers see per-row actions; plain members see a read-only list.
  - **permissions:** visible to the creator and managers only. Has the three switches above.
  - **settings:** name and topic for those allowed, a leave button, and a delete button for the creator only.
- Settings get an "allow channel invites" toggle, on by default.

## Approaches

**A. Extend the `channels` table.** Private channels would share `channels` and `messages`, keyed by an internal ID. This is the least code, because edits, pins and reactions come for free. It was rejected because every all-channel query in `server.js` (search, export, MCP reads, reply previews, report snapshots, roughly 56 call sites) would need a membership check, and a single miss leaks to staff.

**B. Separate store and service, like DMs (chosen).** Private channels get their own tables and a `createPrivateChannelService(deps)` module, the same pattern as `createDmService` and `createDmStore`. Public queries can't return private messages, because the messages aren't in the tables those queries read. This is more code, since message features are reimplemented for the new store, but privacy comes from where the data lives, not from remembering a check.

**C. Turn DMs into group chats.** Rejected. `dm_conversations` is built around exactly two participants (`participant_a < participant_b`, a unique pair). Reshaping it risks working DMs and would make private channels behave like DMs, not channels.

## Shape of the build

**Files**
- `server/private-channels.js` exports `createPrivateChannelStore(database)` and `createPrivateChannelService(deps)`.
- `server.js` builds the service with injected helpers, the same way it builds `dm.js`. It calls `attach(socket)` in the connection handler and `handleHttp(req, res, url)` where needed.

**Tables.** All created by the store with `CREATE TABLE IF NOT EXISTS`:
- `pc_channels`: id, name, topic, creator_email, original_creator_email, created_at, invite_perm, topic_perm, pin_perm
- `pc_members`: channel_id, email, rank (`creator`, `manager` or `member`), joined_at, promoted_at. Primary key is `(channel_id, email)`.
- `pc_invites`: id, channel_id, invitee_email, inviter_email, created_at. Unique on `(channel_id, invitee_email)`.
- `pc_messages`: id, channel_id, owner_email, time, payload_json, edited_at, pinned_at, deleted
- `pc_reactions`: message_id, email, emoji
- `pc_reads`: channel_id, email, last_read_time
- `user_settings.allow_channel_invites`: added as an `ALTER TABLE` migration, default 1.

**Sockets**
- Private channels use room names that can't collide with public rooms, for example `pc:<id>`. A socket joins every member room at connect, and joins or leaves on invite-accept, leave, removal and ban.
- Opening a private channel leaves the current public channel or DM through the existing `deps.leaveChannel(socket)` path and sets `socket.currentPrivate`. Opening a public channel or DM clears it.
- Every emit of private content rechecks the session, ban state and membership at send time, the same way `dm.js` `emitUser` does.

**Shared rules.** Message validation, cooldowns, mute checks and `containsBlockedLink` / `isBlockedImageUrl` come in through deps, the same as `validateContent` and `consumeCooldown` for DMs.

**Reports**
- `reports.target_type` gains `private_message`. SQLite can't widen a `CHECK`, so this needs a rebuild-and-rename migration like the existing one for `reports`.
- The service exposes `reportEvidence(user, messageId)`, mirroring `directMessages.reportEvidence`, which returns only the snapshot.
- The `/admin/reports` UI shows the channel's display name without a link.

**Audit log.** Private channel actions are not written to `action_logs` with message text or member lists. Only creation and deletion are logged, with the opaque channel ID, never the name or members. An ID alone tells staff only that some private channel exists. (builder's call)

**Export.** `/me/export` includes the user's own private messages and the names of channels they belong to. It never includes other members' messages.

**MCP.** User-scoped tools added in `mcp.js`: `list_private_channels`, `read_private_channel` and `send_private_message`. Each calls the service with the token owner's email, and messages they send carry `via = "mcp"`.

**Client**
- `app/app.js` renders private channels in the channel list with a lock icon, plus the invites section.
- The settings panel is a new modal with three tabs.

## Left to the builder

- Exact socket event names and payload shapes.
- Whether pin, reaction and edit code can share helpers with public channels, or is written fresh inside the service.
- Reaction and pin limits, which match public channels.
- History page size, which matches public channels (100).
- Where the gear icon and the settings modal markup go in `index.html`. Follow the existing settings modal patterns and the CSS rules in `CLAUDE.md`.
- Docs updates in `docs/API.md` and the privacy policy wording in `app/privacy.html`.
