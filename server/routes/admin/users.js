import { clerk, io } from "../../context.js";
import { getRole, isVerified, isRedVerified, setRole, setVerified, removeVerified, setRedVerified, getColor, removeRedVerified, setColor, deleteColor, getSession, isBanned, getBanReason, getMute, getStoredUsername, db, getProfileData, getHandle, getHandleHistory, isHidden, getAvatar, getProfileBadges, addBan, isTwoFactorExempt, setTwoFactorExempt } from "../../db/index.js";
import { RED_VERIFIED_COLOR, dropRedColorIfIneligible, normalizeNameColor, canUseRedColor, isBlockedColor } from "../../lib/colors.js";
import { sendJson, readJsonRequest, parseCookies } from "../../lib/http.js";
import { normalizeEmail } from "../../lib/validation.js";
import { getRequestUser, clerkSessionCache } from "../../services/auth.js";
import { addUserProfileBadge, removeUserProfileBadge } from "../../services/badges.js";
import { getActiveClerkSessions } from "../../services/clerk.js";
import { setUserHidden, banUser, kickUser, muteUser, unmuteUser, clearUserCustomStatus, unbanUser } from "../../services/moderation.js";
import { setUserColorEverywhere, emitAllUserLists, forEachUserSocket } from "../../services/presence.js";
import { notifyVerificationChange, emitAuthorProfile, customStatusFor } from "../../services/profiles.js";
import { adminAction } from "./helpers.js";

export async function handleAdminUserRoutes(req, res, url) {
  if (["/admin/verify", "/admin/unverify", "/admin/redverify", "/admin/unredverify"].includes(url.pathname) && req.method === "POST") {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
        return;
      }
      const sess = getRequestUser(req);
      if (!sess || getRole(sess.email) !== 'owner') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (typeof payload.email !== 'string' || !payload.email.trim()) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return;
      }
      const targetEmail = normalizeEmail(payload.email);
      const regular = ['/admin/verify', '/admin/unverify'].includes(url.pathname);
      const currentRole = getRole(targetEmail);
      req.actionAuditDetails = {
        previousRole: currentRole,
        grantModerator: payload.grantModerator === true,
        previouslyVerified: isVerified(targetEmail),
        previouslyRedVerified: isRedVerified(targetEmail),
      };
      if (payload.grantModerator !== undefined && typeof payload.grantModerator !== 'boolean') {
        sendJson(res, 400, { error: 'moderator permission choice must be a boolean' });
        return;
      }
      if (payload.grantModerator === true && url.pathname !== '/admin/verify') {
        sendJson(res, 400, { error: 'moderator permissions can only be granted with regular verification' });
        return;
      }
      if (payload.reason !== undefined && typeof payload.reason !== 'string') {
        sendJson(res, 400, { error: 'reason must be text' });
        return;
      }
      const reason = (payload.reason || '').trim();
      if (reason.length > 200) {
        sendJson(res, 400, { error: 'reason must be 200 characters or fewer' });
        return;
      }
      const newRole = url.pathname === '/admin/verify' && payload.grantModerator === true && currentRole === 'user'
        ? 'mod' : url.pathname === '/admin/unverify' && currentRole === 'mod' ? 'user' : currentRole;
      req.actionAuditDetails.newRole = newRole;
      try {
        // Clerk remains the source of truth when verification changes a role.
        // Sync it first so a failed request cannot leave a local promotion behind.
        if (newRole !== currentRole) {
          const list = await clerk.users.getUserList({ emailAddress: [targetEmail], limit: 1 });
          const clerkUser = list.data?.[0];
          if (!clerkUser) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'no Clerk account found' }));
            return;
          }
          await clerk.users.updateUserMetadata(clerkUser.id, { publicMetadata: { role: newRole } });
          setRole(targetEmail, newRole);
        }
        if (url.pathname === '/admin/verify') setVerified(targetEmail);
        if (url.pathname === '/admin/unverify') removeVerified(targetEmail);
        if (url.pathname === '/admin/redverify') {
          setRedVerified(targetEmail);
          if (!getColor(targetEmail)) setUserColorEverywhere(targetEmail, RED_VERIFIED_COLOR);
        }
        if (url.pathname === '/admin/unredverify') {
          removeRedVerified(targetEmail);
          dropRedColorIfIneligible(targetEmail);
        }

        const verified = isVerified(targetEmail);
        const redVerified = isRedVerified(targetEmail);
        notifyVerificationChange(targetEmail, { role: currentRole,
          verified: req.actionAuditDetails.previouslyVerified,
          redVerified: req.actionAuditDetails.previouslyRedVerified }, regular ? "regular" : "red", reason);
        for (const socket of io.sockets.sockets.values()) {
          if (['admin', 'owner'].includes(socket.userRole)) socket.emit('userVerificationChanged', targetEmail);
        }
        emitAllUserLists();
        emitAuthorProfile(targetEmail);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, role: newRole, verified, redVerified }));
      } catch (error) {
        console.error('verification update failed:', error);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'could not update verification. try again.' }));
      }
    });
    return true;
  }

  if (url.pathname === "/admin/hide" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => setUserHidden(sess.email, payload.email, true));
    return true;
  }

  if (url.pathname === "/admin/unhide" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => setUserHidden(sess.email, payload.email, false));
    return true;
  }

  if (url.pathname === "/admin/user/color" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return true;
    }
    const sess = getRequestUser(req);
    const sessRole = sess ? getRole(sess.email) : "user";
    if (!sess || !["admin", "owner"].includes(sessRole)) {
      sendJson(res, 403, { error: "forbidden" });
      return true;
    }
    if (typeof payload.email !== "string" || !payload.email.trim()) {
      sendJson(res, 400, { error: "email required" });
      return true;
    }
    const targetEmail = normalizeEmail(payload.email);
    const roleValues = { user: 0, mod: 1, admin: 2, owner: 3 };
    if (targetEmail !== normalizeEmail(sess.email) && (roleValues[getRole(targetEmail)] ?? 0) >= roleValues[sessRole]) {
      sendJson(res, 403, { error: "you can only change colors for users with a lower role" });
      return true;
    }
    const color = normalizeNameColor(payload.color, canUseRedColor(targetEmail));
    if (color === undefined) {
      sendJson(res, 400, { error: "enter a hex color, a color name or a pride flag" });
      return true;
    }
    if (color && isBlockedColor(color)) {
      sendJson(res, 400, { error: "that color is too hard to read; choose another" });
      return true;
    }
    req.actionAuditDetails = { previousColor: getColor(targetEmail), color: color || "default" };
    if (color) setColor(targetEmail, color);
    else deleteColor(targetEmail);
    forEachUserSocket(targetEmail, s => {
      s.cachedColor = color;
      s.emit("colorChanged", color);
    });
    emitAllUserLists();
    emitAuthorProfile(targetEmail);
    sendJson(res, 200, { success: true, color });
    return true;
  }

  if (url.pathname === "/admin/user/2fa-exempt" && req.method === "POST") {
    let payload;
    try {
      payload = await readJsonRequest(req, 4 * 1024);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: "invalid request" });
      return true;
    }
    const sess = getRequestUser(req);
    if (!sess || getRole(sess.email) !== "owner") {
      sendJson(res, 403, { error: "forbidden" });
      return true;
    }
    if (typeof payload.email !== "string" || !payload.email.trim()) {
      sendJson(res, 400, { error: "email required" });
      return true;
    }
    if (typeof payload.exempt !== "boolean") {
      sendJson(res, 400, { error: "exempt must be a boolean" });
      return true;
    }
    const targetEmail = normalizeEmail(payload.email);
    if (targetEmail === normalizeEmail(sess.email)) {
      sendJson(res, 403, { error: "you can't change this for your own account" });
      return true;
    }
    req.actionAuditDetails = { previouslyExempt: isTwoFactorExempt(targetEmail) };
    setTwoFactorExempt(targetEmail, payload.exempt);
    sendJson(res, 200, { success: true, twoFactorExempt: payload.exempt });
    return true;
  }

  if (url.pathname === '/admin/user/info' && req.method === "GET") {
    try {
      const sessionId = parseCookies(req).session;
      const targetEmail = url.searchParams.get('email')

      const sess = sessionId ? getSession(sessionId) : null
      const sessRole = sess ? getRole(sess.email) : 'user'

      if (!sess || !["admin", 'owner'].includes(sessRole)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return true
      }

      if (!targetEmail) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return true
      }

      const role = getRole(targetEmail)
      const verified = isVerified(targetEmail)
      const redVerified = isRedVerified(targetEmail)
      const banned = isBanned(targetEmail)
      const banReason = banned ? getBanReason(targetEmail) : null
      const muteData = getMute(targetEmail)
      const muted = !!muteData && (muteData.until === null || muteData.until > Date.now())
      const muteReason = muteData?.reason || null
      const muteUntil = muteData?.until || null

      let username = null
      for (const [, s] of io.sockets.sockets) {
        if (s.userEmail === targetEmail && s.username) {
          username = s.username
          break
        }
      }
      if (!username) {
        username = getStoredUsername(targetEmail) || null;
      }

      const online = [...io.sockets.sockets.values()].some(
        s => s.userEmail === targetEmail && s.username
      );

      const messageCount = db.prepare(
        "SELECT COUNT(*) as count FROM messages WHERE owner_email = ?"
      ).get(targetEmail)?.count || 0;

      const profileData = getProfileData(targetEmail)
      let createdAt = null
      let joinedEstimated = true

      const firstMessage = db.prepare(
        "SELECT MIN(time) as first FROM messages WHERE owner_email = ?"
      ).get(targetEmail)
      if (firstMessage?.first) {
        createdAt = firstMessage.first
      }

      let clerkId = null
      let lastSignInAt = null
      let activeSessions = null;
      let twoFactorEnabled = null;
      let clerkBanned = null;
      let clerkUsername = null;

      try {
          const sessionRow = db.prepare(
            "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
          ).get(targetEmail)
          clerkId = sessionRow?.clerk_id || null

          if (!clerkId) {
            const list = await clerk.users.getUserList({
              emailAddress: [targetEmail],
              limit: 1
            })
            clerkId = list.data?.[0]?.id || null
          }

          if (clerkId) {
            const clerkUser = await clerk.users.getUser(clerkId);
            twoFactorEnabled = !!clerkUser.twoFactorEnabled;
            clerkBanned = !!clerkUser.banned;
            clerkUsername =
              clerkUser.username ||
              [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") ||
              null;
            lastSignInAt = clerkUser.lastSignInAt || null

            try {
              const sessionList = await clerk.sessions.getSessionList({
                userId: clerkId,
                status: 'active'
              });
              activeSessions = sessionList.totalCount ?? sessionList.data?.length ?? 0;
            } catch (e) {
              console.error('failed to fetch sessions:', e);
              activeSessions = null;
            }

            if (clerkUser.createdAt) {
              createdAt = clerkUser.createdAt
              joinedEstimated = false
            }
          }
      } catch (e) {
        console.error('failed to fetch clerk data: ', e)
      }

      username = username || clerkUsername || targetEmail.split("@")[0];

      const result = {
        email: targetEmail,
        username,
        handle: getHandle(targetEmail),
        handleHistory: getHandleHistory(targetEmail),
        role,
        hidden: isHidden(normalizeEmail(targetEmail)),
        color: getColor(targetEmail),
        verified,
        redVerified,
        online,
        avatar: getAvatar(targetEmail),
        profile: {
          bio: profileData.bio || '',
          pronouns: profileData.pronouns || '',
          status: profileData.status || '',
          lastSeen: online ? null : profileData.lastSeen,
          customStatus: customStatusFor(targetEmail, { includeHidden: true }),
        },
        profileBadges: getProfileBadges(targetEmail),
        moderationHistory: db.prepare(`SELECT id, occurred_at, actor_username, actor_role, action, outcome, details_json
          FROM action_logs WHERE target = ? COLLATE NOCASE AND category IN ('moderation', 'verification', 'accounts')
          ORDER BY occurred_at DESC, id DESC LIMIT 50`).all(targetEmail).map(row => {
            let details = {}; try { details = JSON.parse(row.details_json || '{}'); } catch {}
            return { id: row.id, time: row.occurred_at, actor: row.actor_username || 'staff',
              role: row.actor_role, action: row.action, outcome: row.outcome,
              reason: details.reason || '', duration: details.duration };
          }),
        reports: db.prepare(`SELECT id, created_at, status, target_type, reason FROM reports
          WHERE target_email = ? COLLATE NOCASE ORDER BY created_at DESC, id DESC LIMIT 50`).all(targetEmail),
        publicActivity: db.prepare(`SELECT m.id, m.time, m.text, m.image, m.channel, c.name AS channel_name
          FROM messages m LEFT JOIN channels c ON c.name = m.channel
          WHERE m.owner_email = ? AND COALESCE(m.system, 0) = 0
          ORDER BY m.time DESC LIMIT 50`).all(targetEmail),
        clerkId,
        createdAt,
        joinedEstimated,
        lastSignInAt,
        messageCount,
        activeSessions,
        clerkBanned,
        twoFactorEnabled,
        twoFactorExempt: isTwoFactorExempt(targetEmail),
        banned,
        banReason,
        muted,
        muteReason,
        muteUntil
      };

      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(result));
    } catch (e) {
      console.error('Error in /admin/user/info:', e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal server error' }));
    }
    return true
  }

  if (url.pathname === "/admin/user/sessions" && req.method === "GET") {
    try {
      const sessionId = parseCookies(req).session;
      const targetEmail = url.searchParams.get('email')

      const sess = sessionId ? getSession(sessionId) : null
      const sessRole = sess ? getRole(sess.email) : 'user'

      if (!sess || !['admin', 'owner'].includes(sessRole)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return true
      }

      if (!targetEmail) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return true
      }


      let clerkId = null
      const sessionRow = db.prepare(
        "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
      ).get(targetEmail)
      clerkId = sessionRow?.clerk_id || null

      if (!clerkId) {
        try {
          const list = await clerk.users.getUserList({
            emailAddress: [targetEmail],
            limit: 1
          })
          clerkId = list.data?.[0]?.id || null
        } catch (e) {
          console.error('failed to fetch clerk id: ', e)
         }
      }

      if (!clerkId) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ sessions: [] }));
        return true
      }

      try {
        const sessions = (await getActiveClerkSessions(clerkId)).map(s => ({
          id: s.id,
          status: s.status,
          lastActiveAt: s.lastActiveAt,
          createdAt: s.createdAt,
          clientType: s.latestActivity?.deviceType || 'unknown'
        }))

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ sessions }));
      } catch (e) {
        console.error('failed to fetch sessions', e)
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'failed to fetch sessions' }));
      }
    } catch (e) {
      console.error('endpoint error: ', e)
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal server error' }));
    }
    return true
  }

  if (url.pathname === "/admin/user/ban" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = banUser(sess.email, payload.email, payload.reason);
      req.actionAuditDetails = { reason: result.reason };
      return {};
    });
    return true;
  }

  if (url.pathname === "/admin/user/kick" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = kickUser(sess.email, payload.email, payload.reason);
      req.actionAuditDetails = { reason: result.reason };
      return { kicked: result.kicked };
    });
    return true;
  }

  if (url.pathname === "/admin/user/mute" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = muteUser(sess.email, payload.email, payload.duration, payload.reason);
      req.actionAuditDetails = { reason: result.muteReason, duration: payload.duration ?? "indefinite" };
      return result;
    });
    return true;
  }

  if (url.pathname === "/admin/user/unmute" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => unmuteUser(sess.email, payload.email));
    return true;
  }

  if (url.pathname === "/admin/user/badge/add" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => addUserProfileBadge(sess.email, payload.email, payload));
    return true;
  }

  if (url.pathname === "/admin/user/badge/remove" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => {
      const result = removeUserProfileBadge(sess.email, payload.email, payload.id);
      req.actionAuditDetails = { label: result.badge.label, emoji: result.badge.emoji || undefined };
      return result;
    });
    return true;
  }

  if (url.pathname === "/admin/user/custom-status/clear" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => clearUserCustomStatus(sess.email, typeof payload.email === "string" ? payload.email : null));
    return true;
  }

  if (url.pathname === "/admin/user/role" && req.method === "POST") {
    let body = ''
    req.on('data', (d) => { body += d });
    req.on('end', async () => {
      try {
        const { email: targetEmail, role: newRole } = JSON.parse(body);
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : 'user'

        if (!sess || !["admin", 'owner'].includes(sessRole)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ 'error': 'forbidden' }));
          return
        }

        if (!targetEmail || !newRole) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'email and role required' }));
          return
        }

        const validRoles = ['user', 'mod', 'admin', 'owner'];
        if (!validRoles.includes(newRole)) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid role' }));
          return
        }

        if (targetEmail === sess.email) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: "can't change your own role" }));
          return
        }

        if (sessRole === "admin" && !["user", "mod"].includes(newRole)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'admins can only promote to mod' }));
          return
        }

        const currentRole = getRole(targetEmail)
        const previousVerification = { role: currentRole, verified: isVerified(targetEmail), redVerified: isRedVerified(targetEmail) };
        req.actionAuditDetails = { previousRole: currentRole };
        if (currentRole === 'owner' && sessRole !== 'owner') {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'only owner can set/remove owner role' }));
          return
        }


        setRole(targetEmail, newRole)
        dropRedColorIfIneligible(targetEmail)

        try {
          const list = await clerk.users.getUserList({
            emailAddress: [targetEmail],
            limit: 1
          })
          const clerkUser = list.data?.[0]

          if (clerkUser) {
            await clerk.users.updateUserMetadata(clerkUser.id, {
              publicMetadata: { role: newRole }
            });
          }
        } catch (e) {
          console.error('failed to update clerk metadata', e);
        }
        forEachUserSocket(targetEmail, (s) => {
          s.userRole = newRole;
        })

        if (["mod", 'admin', 'owner'].includes(newRole)) {
          setVerified(targetEmail)
          forEachUserSocket(targetEmail, (s) => {
            s.cachedVerified = true
          });
        } else if (newRole === 'user') {
          if (currentRole === "mod") {
            removeVerified(targetEmail)
            forEachUserSocket(targetEmail, (s) => {
              s.cachedVerified = false
            })
          }
        }

        notifyVerificationChange(targetEmail, previousVerification);
        emitAuthorProfile(targetEmail);

        // Emit to admin users for auto-refresh
        for (const [, s] of io.sockets.sockets) {
          if (['admin', 'owner'].includes(s.userRole)) {
            s.emit('userRoleChanged', targetEmail);
          }
        }

        emitAllUserLists()

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        console.error('role endpoint error: ', e)
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
      }
    })
    return true
  }

  if (url.pathname === "/admin/user/revoke-session" && req.method === "POST") {
    let body = ''
    req.on('data', (d) => { body += d });
    req.on('end', async () => {
      try {
        const { sessionId: targetSessionId } = JSON.parse(body)
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : "user"

        if (!sess || !['admin', 'owner'].includes(sessRole)) {
          res.writeHead(403, { "content-type": 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return
        }

        if (!targetSessionId) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'sessionId required' }));
          return
        }

        try {
          await clerk.sessions.revokeSession(targetSessionId)

          clerkSessionCache.set(targetSessionId, {
            active: false,
            checkedAt: Date.now()
          });

          for (const [, s] of io.sockets.sockets) {
            if (s.clerkSessionId === targetSessionId) {
              s.emit('kicked', 'session revoked by admin')
              s.skipLeaveMessage = true
              s.disconnect()
            }
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (e) {
          console.error('failed to revoke session: ', e);
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'failed to revoke session' }));
        }
      } catch (e) {
        console.error('revoke-session error: ', e);
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
      }
    })
    return true
  }

  if (url.pathname === "/admin/user/revoke-all-sessions" && req.method === "POST") {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on('end', async () => {
      try {
        const { email: targetEmail } = JSON.parse(body);
        const sess = getRequestUser(req)
        const sessRole = sess ? getRole(sess.email) : 'user'

        if (!sess || !["admin", 'owner'].includes(sessRole)) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'forbidden' }));
          return
        }

        if (!targetEmail) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'email required' }));
          return;
        }

        if (targetEmail === sess.email) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'cannot revoke your own sessions' }));
          return
        }


        let clerkId = null
        const sessionRow = db.prepare(
          "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
        ).get(targetEmail)
        clerkId = sessionRow?.clerk_id || null

        if (!clerkId) {
          try {
            const list = await clerk.users.getUserList({
              emailAddress: [targetEmail],
              limit: 1
            })
            clerkId = list.data?.[0]?.id || null;
          } catch (e) {
            console.error('failed to fetch clerk id: ', e);
          }
        }
        if (!clerkId) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true, revokedCount: 0 }));
          return
        }

        try {
          const activeSessions = await getActiveClerkSessions(clerkId);
          let revokedCount = 0;
          let failedCount = 0;

          for (const sess of activeSessions) {
            if (sess.status === "active") {
              try {
                await clerk.sessions.revokeSession(sess.id);
                clerkSessionCache.set(sess.id, {
                  active: false,
                  checkedAt: Date.now()
                })
                revokedCount++;
              } catch (e) {
                failedCount++;
                console.error(`failed to revoke session ${sess.id}: `, e)
              }
            }
          }

          forEachUserSocket(targetEmail, (s) => {
            s.emit('kicked', 'session revoked by admin')
            s.skipLeaveMessage = true
            s.disconnect()
          })

          res.writeHead(failedCount ? 500 : 200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(failedCount
            ? { error: `failed to revoke ${failedCount} session(s); ${revokedCount} revoked`, revokedCount, failedCount }
            : { success: true, revokedCount }));
        } catch (e) {
          console.error("Failed to revoke sessions:", e);
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "failed to revoke sessions" }));
        }
      } catch (e) {
        console.error("/admin/user/revoke-all-sessions error:", e);
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid request" }));
      }
    })
    return true
  }

  if (url.pathname === "/admin/user/ban-clerk" && req.method === "POST") {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on('end', async () => {
      try {
        const { email: targetEmail } = JSON.parse(body);
        const sess = getRequestUser(req);
        const sessRole = sess ? getRole(sess.email) : "user";

        if (!sess || sessRole !== "owner") {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "owner only" }));
          return;
        }

        if (!targetEmail) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "email required" }));
          return;
        }

        if (targetEmail === sess.email) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "cannot ban yourself" }));
          return;
        }

        let clerkId = null;
        const sessionRow = db.prepare(
          "SELECT clerk_id FROM sessions WHERE email = ? AND clerk_id IS NOT NULL LIMIT 1"
        ).get(targetEmail);
        clerkId = sessionRow?.clerk_id || null;

        if (!clerkId) {
          try {
            const list = await clerk.users.getUserList({
              emailAddress: [targetEmail],
              limit: 1
            });
            clerkId = list.data?.[0]?.id || null;
          } catch (e) {
            console.error("failed to find clerk id: ", e);
          }
        }

        if (!clerkId) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "no clerk account found" }));
          return;
        }
        try {
          await clerk.users.banUser(clerkId)

          addBan(targetEmail, 'clerk account banned')

          forEachUserSocket(targetEmail, (s) => {
            s.emit('banned', 'clerk account banned')
            s.skipLeaveMessage = true
            s.disconnect()
          })

          emitAllUserLists()

          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (e) {
          console.error('failed to clerk ban: ', e);
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'failed to ban' }));
        }
      } catch (e) {
        console.error('clerk ban endpoint error: ', e);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid request' }));
      }
    })
    return true
  }

  if (url.pathname === "/admin/user/unban" && req.method === "POST") {
    await adminAction(req, res, (sess, payload) => unbanUser(sess.email, payload.email));
    return true;
  }

  if (url.pathname === "/admin/user/clerk-status" && req.method === "GET") {
    try {
      const sessionId = parseCookies(req).session;
      const targetEmail = url.searchParams.get('email')

      const sess = sessionId ? getSession(sessionId) : null
      const sessRole = sess ? getRole(sess.email) : 'user'

      if (!sess || !['admin', 'owner'].includes(sessRole)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return true;
      }

      if (!targetEmail) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'email required' }));
        return true;
      }


      try {
        const list = await clerk.users.getUserList({
          emailAddress: [targetEmail],
          limit: 1
        });
        const clerkUser = list.data?.[0];

        if (!clerkUser) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ clerkBanned: false }));
          return true;
        }

        const clerkBanned = clerkUser.banned || false;

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ clerkBanned }));
      } catch (e) {
        console.error('failed to check clerk ban status:', e);
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'failed to check clerk ban status' }));
      }
    } catch (e) {
      console.error('clerk status error:', e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'failed to check clerk ban status' }));
    }
    return true
  }
  return false;
}
