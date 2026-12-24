import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { db, runInTransaction, mergePlayerIntoUser } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, "..");

// Lightweight zero-dependency .env loader (does not overwrite existing process.env)
function loadEnvFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // ignore missing/unreadable .env
  }
}

loadEnvFile(path.join(ROOT_DIR, ".env"));

const SESSION_COOKIE = "va_session";
const OAUTH_STATE_COOKIE = "va_oauth_state";
const SESSION_TTL_DAYS = 30;
const SESSION_TTL_SEC = SESSION_TTL_DAYS * 86400;

// --- Prepared SQLite Statements ---
const stmtFindIdentity = db.prepare(`
  SELECT u.id, u.display_name, u.avatar_url, ui.provider, ui.provider_sub
  FROM user_identities ui
  JOIN users u ON u.id = ui.user_id
  WHERE ui.provider = ? AND ui.provider_sub = ?
`);

const stmtInsertUser = db.prepare(`
  INSERT INTO users (id, display_name, avatar_url, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
`);

const stmtUpdateUserAvatar = db.prepare(`
  UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?
`);

const stmtUpdateUserDisplayName = db.prepare(`
  UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?
`);

const stmtInsertIdentity = db.prepare(`
  INSERT INTO user_identities (provider, provider_sub, user_id, username, email, avatar_url, linked_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(provider, provider_sub) DO UPDATE SET
    username = excluded.username,
    email = excluded.email,
    avatar_url = excluded.avatar_url
`);

const stmtInsertSession = db.prepare(`
  INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
  VALUES (?, ?, ?, ?)
`);

const stmtGetSessionUser = db.prepare(`
  SELECT s.token_hash, s.expires_at, u.id, u.display_name, u.avatar_url
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ?
`);

const stmtDeleteSession = db.prepare(`
  DELETE FROM sessions WHERE token_hash = ?
`);

const stmtPruneExpiredSessions = db.prepare(`
  DELETE FROM sessions WHERE expires_at < ?
`);

const stmtUserProviders = db.prepare(`
  SELECT provider, username FROM user_identities WHERE user_id = ?
`);

function hashToken(raw) {
  return crypto.createHash("sha256").update(String(raw)).digest("hex");
}

function sanitizeDisplayName(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 20);
  return cleaned || "Player";
}

function sanitizeGuestPid(raw) {
  const s = String(raw || "").trim();
  return /^[a-zA-Z0-9_-]{8,64}$/.test(s) ? s : null;
}

function sanitizeReturnTo(raw) {
  const s = String(raw || "/").trim();
  // Strictly allow relative same-origin paths only
  if (!s.startsWith("/") || s.startsWith("//") || s.includes("\\")) return "/";
  return s.slice(0, 200);
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isHttpsRequest(req) {
  const xfProto = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim();
  if (xfProto === "https") return true;
  if (req.socket?.encrypted) return true;
  const host = String(req.headers?.host || "");
  if (host.endsWith(".ts.net")) return true;
  return false;
}

function getOrigin(req) {
  if (process.env.PUBLIC_ORIGIN) {
    return process.env.PUBLIC_ORIGIN.replace(/\/+$/, "");
  }
  const proto = isHttpsRequest(req) ? "https" : "http";
  const host = req.headers?.["x-forwarded-host"] || req.headers?.host || "localhost:3000";
  return `${proto}://${host}`;
}

function serializeCookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path || "/"}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.httpOnly !== false) parts.push("HttpOnly");
  parts.push(`SameSite=${opts.sameSite || "Lax"}`);
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

function appendCookie(res, cookieStr) {
  const prev = res.getHeader("Set-Cookie");
  if (!prev) {
    res.setHeader("Set-Cookie", [cookieStr]);
  } else if (Array.isArray(prev)) {
    res.setHeader("Set-Cookie", [...prev, cookieStr]);
  } else {
    res.setHeader("Set-Cookie", [String(prev), cookieStr]);
  }
}

export function getAuthProviders() {
  return {
    discord: Boolean(process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET),
    google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  };
}

export function getSessionUser(req) {
  const cookies = parseCookies(req?.headers?.cookie);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken) return null;

  const tokenHash = hashToken(rawToken);
  const row = stmtGetSessionUser.get(tokenHash);
  if (!row) return null;

  if (row.expires_at < new Date().toISOString()) {
    stmtDeleteSession.run(tokenHash);
    return null;
  }

  const providers = stmtUserProviders.all(row.id).map((p) => p.provider);
  return {
    id: row.id,
    displayName: row.display_name,
    avatarUrl: row.avatar_url || null,
    providers,
  };
}

export function updateSignedInDisplayName(userId, rawName) {
  const cleaned = sanitizeDisplayName(rawName);
  if (!cleaned) return { error: "Please enter a display name." };
  const now = new Date().toISOString();
  runInTransaction(() => {
    stmtUpdateUserDisplayName.run(cleaned, now, userId);
    db.prepare("UPDATE era_daily_sessions SET player_name = ? WHERE player_id = ?").run(
      cleaned,
      userId
    );
    db.prepare("UPDATE sprawl_players SET name = ? WHERE id = ?").run(cleaned, userId);
  });
  return { ok: true, displayName: cleaned };
}

function createSessionCookie(req, res, userId) {
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_SEC * 1000);
  const rawToken = crypto.randomBytes(32).toString("base64url");
  stmtPruneExpiredSessions.run(now.toISOString());
  stmtInsertSession.run(hashToken(rawToken), userId, now.toISOString(), expires.toISOString());
  appendCookie(
    res,
    serializeCookie(SESSION_COOKIE, rawToken, {
      maxAge: SESSION_TTL_SEC,
      httpOnly: true,
      sameSite: "Lax",
      secure: isHttpsRequest(req),
    })
  );
}

/**
 * Provider-agnostic account upsert + optional guest merge + link to currently logged-in user.
 * Works identically for Discord today and Google later.
 */
function finishProviderLogin({
  provider,
  providerSub,
  displayName,
  username,
  email,
  avatarUrl,
  currentUserId,
  guestPid,
}) {
  const now = new Date().toISOString();
  const existing = stmtFindIdentity.get(provider, providerSub);
  let userId = null;
  let finalDisplayName = sanitizeDisplayName(displayName);

  runInTransaction(() => {
    if (existing) {
      userId = existing.id;
      finalDisplayName = existing.display_name;
      if (avatarUrl && avatarUrl !== existing.avatar_url) {
        stmtUpdateUserAvatar.run(avatarUrl, now, userId);
      }
      stmtInsertIdentity.run(
        provider,
        providerSub,
        userId,
        username || null,
        email || null,
        avatarUrl || null,
        now
      );
    } else if (currentUserId) {
      // Link a new provider (e.g. Google later) onto the currently signed-in account
      userId = currentUserId;
      const curRow = db.prepare("SELECT display_name FROM users WHERE id = ?").get(userId);
      if (curRow) finalDisplayName = curRow.display_name;
      stmtInsertIdentity.run(
        provider,
        providerSub,
        userId,
        username || null,
        email || null,
        avatarUrl || null,
        now
      );
    } else {
      // Create a new canonical user account
      userId = `u_${crypto.randomBytes(8).toString("hex")}`;
      stmtInsertUser.run(userId, finalDisplayName, avatarUrl || null, now, now);
      stmtInsertIdentity.run(
        provider,
        providerSub,
        userId,
        username || null,
        email || null,
        avatarUrl || null,
        now
      );
    }
  });

  // Merge the browser's anonymous guest history into the canonical user account
  let mergeStats = { eraMerged: 0, eraDroppedDupes: 0, sprawlMerged: false };
  if (guestPid && guestPid !== userId && !guestPid.startsWith("u_")) {
    mergeStats = mergePlayerIntoUser(guestPid, userId, finalDisplayName);
  }

  return { userId, displayName: finalDisplayName, mergeStats };
}

function buildDiscordAvatarUrl(u) {
  if (u.avatar) {
    const ext = u.avatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${ext}?size=128`;
  }
  try {
    const idx = Number((BigInt(u.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
  } catch {
    return "https://cdn.discordapp.com/embed/avatars/0.png";
  }
}

export function mountAuthRoutes(app, { onLeaderboardChanged } = {}) {
  app.get("/api/me", (req, res) => {
    res.json({
      user: getSessionUser(req),
      providers: getAuthProviders(),
    });
  });

  app.post("/auth/logout", (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE];
    if (rawToken) {
      stmtDeleteSession.run(hashToken(rawToken));
    }
    appendCookie(
      res,
      serializeCookie(SESSION_COOKIE, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
        secure: isHttpsRequest(req),
      })
    );
    res.json({ ok: true });
  });

  // --- Discord OAuth2 ---
  app.get("/auth/discord", (req, res) => {
    const clientId = process.env.DISCORD_CLIENT_ID;
    if (!clientId || !process.env.DISCORD_CLIENT_SECRET) {
      return res.status(503).send("Discord sign-in is not configured on this server.");
    }

    const nonce = crypto.randomBytes(16).toString("base64url");
    const guestPid = sanitizeGuestPid(req.query.guestPid);
    const returnTo = sanitizeReturnTo(req.query.returnTo);
    const payload = JSON.stringify({ nonce, guestPid, returnTo });

    appendCookie(
      res,
      serializeCookie(OAUTH_STATE_COOKIE, Buffer.from(payload).toString("base64url"), {
        maxAge: 600,
        httpOnly: true,
        sameSite: "Lax",
        secure: isHttpsRequest(req),
      })
    );

    const redirectUri = `${getOrigin(req)}/auth/discord/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "identify",
      state: nonce,
    });
    res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
  });

  app.get("/auth/discord/callback", async (req, res) => {
    const clientId = process.env.DISCORD_CLIENT_ID;
    const clientSecret = process.env.DISCORD_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return res.status(503).send("Discord sign-in is not configured.");
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawStateCookie = cookies[OAUTH_STATE_COOKIE];
    // Always clear state cookie
    appendCookie(
      res,
      serializeCookie(OAUTH_STATE_COOKIE, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
        secure: isHttpsRequest(req),
      })
    );

    if (req.query.error) {
      return res.redirect("/?auth_error=cancelled");
    }

    const code = String(req.query.code || "");
    const returnedState = String(req.query.state || "");
    if (!code || !returnedState || !rawStateCookie) {
      return res.redirect("/?auth_error=invalid_state");
    }

    let stateObj = null;
    try {
      stateObj = JSON.parse(Buffer.from(rawStateCookie, "base64url").toString("utf8"));
    } catch {
      return res.redirect("/?auth_error=invalid_state");
    }

    if (!stateObj?.nonce || stateObj.nonce !== returnedState) {
      return res.redirect("/?auth_error=state_mismatch");
    }

    const redirectUri = `${getOrigin(req)}/auth/discord/callback`;

    try {
      const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
        }),
      });

      if (!tokenRes.ok) {
        console.warn("[auth/discord] Token exchange failed:", tokenRes.status);
        return res.redirect("/?auth_error=token_failed");
      }

      const tokenData = await tokenRes.json();
      const accessToken = tokenData.access_token;
      if (!accessToken) {
        return res.redirect("/?auth_error=token_failed");
      }

      const userRes = await fetch("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!userRes.ok) {
        console.warn("[auth/discord] User fetch failed:", userRes.status);
        return res.redirect("/?auth_error=profile_failed");
      }

      const discordUser = await userRes.json();
      const currentUser = getSessionUser(req);

      const { userId, mergeStats } = finishProviderLogin({
        provider: "discord",
        providerSub: String(discordUser.id),
        displayName: discordUser.global_name || discordUser.username || "Discord Player",
        username: discordUser.username || null,
        email: discordUser.email || null,
        avatarUrl: buildDiscordAvatarUrl(discordUser),
        currentUserId: currentUser?.id || null,
        guestPid: stateObj.guestPid || null,
      });

      createSessionCookie(req, res, userId);

      if (
        (mergeStats.eraMerged > 0 || mergeStats.eraDroppedDupes > 0 || mergeStats.sprawlMerged) &&
        typeof onLeaderboardChanged === "function"
      ) {
        onLeaderboardChanged();
      }

      res.redirect(sanitizeReturnTo(stateObj.returnTo));
    } catch (err) {
      console.error("[auth/discord] Callback error:", err.message);
      res.redirect("/?auth_error=server_error");
    }
  });

  // --- Google OAuth2 (OpenID Connect) ---
  app.get("/auth/google", (req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId || !process.env.GOOGLE_CLIENT_SECRET) {
      return res.status(503).send("Google sign-in is not configured on this server.");
    }

    const nonce = crypto.randomBytes(16).toString("base64url");
    const guestPid = sanitizeGuestPid(req.query.guestPid);
    const returnTo = sanitizeReturnTo(req.query.returnTo);
    const payload = JSON.stringify({ nonce, guestPid, returnTo });

    appendCookie(
      res,
      serializeCookie(OAUTH_STATE_COOKIE, Buffer.from(payload).toString("base64url"), {
        maxAge: 600,
        httpOnly: true,
        sameSite: "Lax",
        secure: isHttpsRequest(req),
      })
    );

    const redirectUri = `${getOrigin(req)}/auth/google/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: nonce,
      prompt: "select_account",
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  app.get("/auth/google/callback", async (req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return res.status(503).send("Google sign-in is not configured.");
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawStateCookie = cookies[OAUTH_STATE_COOKIE];
    appendCookie(
      res,
      serializeCookie(OAUTH_STATE_COOKIE, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
        secure: isHttpsRequest(req),
      })
    );

    if (req.query.error) {
      return res.redirect("/?auth_error=cancelled");
    }

    const code = String(req.query.code || "");
    const returnedState = String(req.query.state || "");
    if (!code || !returnedState || !rawStateCookie) {
      return res.redirect("/?auth_error=invalid_state");
    }

    let stateObj = null;
    try {
      stateObj = JSON.parse(Buffer.from(rawStateCookie, "base64url").toString("utf8"));
    } catch {
      return res.redirect("/?auth_error=invalid_state");
    }

    if (!stateObj?.nonce || stateObj.nonce !== returnedState) {
      return res.redirect("/?auth_error=state_mismatch");
    }

    const redirectUri = `${getOrigin(req)}/auth/google/callback`;

    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
        }),
      });

      if (!tokenRes.ok) {
        console.warn("[auth/google] Token exchange failed:", tokenRes.status);
        return res.redirect("/?auth_error=token_failed");
      }

      const tokenData = await tokenRes.json();
      const accessToken = tokenData.access_token;
      if (!accessToken) {
        return res.redirect("/?auth_error=token_failed");
      }

      const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!userRes.ok) {
        console.warn("[auth/google] User fetch failed:", userRes.status);
        return res.redirect("/?auth_error=profile_failed");
      }

      const googleUser = await userRes.json();
      if (!googleUser?.sub) {
        return res.redirect("/?auth_error=profile_failed");
      }

      const currentUser = getSessionUser(req);
      const fallbackName = googleUser.email ? googleUser.email.split("@")[0] : "Google Player";

      const { userId, mergeStats } = finishProviderLogin({
        provider: "google",
        providerSub: String(googleUser.sub),
        displayName: googleUser.name || googleUser.given_name || fallbackName,
        username: googleUser.email || null,
        email: googleUser.email || null,
        avatarUrl: googleUser.picture || null,
        currentUserId: currentUser?.id || null,
        guestPid: stateObj.guestPid || null,
      });

      createSessionCookie(req, res, userId);

      if (
        (mergeStats.eraMerged > 0 || mergeStats.eraDroppedDupes > 0 || mergeStats.sprawlMerged) &&
        typeof onLeaderboardChanged === "function"
      ) {
        onLeaderboardChanged();
      }

      res.redirect(sanitizeReturnTo(stateObj.returnTo));
    } catch (err) {
      console.error("[auth/google] Callback error:", err.message);
      res.redirect("/?auth_error=server_error");
    }
  });
}
