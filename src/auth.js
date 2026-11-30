// Spoken Light Phase 1: Cloudflare-Native Auth, Revocable D1 Sessions, Metering & Admin API
// Zero external dependencies — pure Web Crypto + D1

export const SESSION_COOKIE_NAME = "sl_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PBKDF2_ITERATIONS = 100000;
const RATE_LIMIT_MAX_FAILURES = 5; // 6th attempt returns 429
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000; // 15 minutes

const RESERVED_SLUGS = new Set([
  "admin", "api", "booth", "live", "listen", "overlay", "login", "register",
  "signup", "logout", "reset", "demo", "www", "app", "static", "assets",
  "public", "sermons", "stats", "about", "health", "billing", "webhook"
]);

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex) {
  if (!hex || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const val = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(val)) return null;
    out[i] = val;
  }
  return out;
}

export function randomHex(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function generateId(prefix = "id") {
  return `${prefix}_${randomHex(12)}`;
}

export async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input || ""));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

export function timingSafeEqual(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  const maxLen = Math.max(strA.length, strB.length);
  let diff = strA.length ^ strB.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < strA.length ? strA.charCodeAt(i) : 0;
    const cb = i < strB.length ? strB.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

export async function hashPassword(password) {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS
    },
    keyMaterial,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(saltBytes)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = parseInt(parts[1], 10);
  const saltBytes = hexToBytes(parts[2]);
  const expectedHex = parts[3];
  if (!iterations || !saltBytes || !expectedHex) return false;
  try {
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const derived = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: saltBytes,
        iterations
      },
      keyMaterial,
      256
    );
    return timingSafeEqual(bytesToHex(new Uint8Array(derived)), expectedHex);
  } catch (_) {
    return false;
  }
}

export function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function isSecureRequest(request) {
  try {
    const url = new URL(request.url);
    return url.protocol === "https:";
  } catch (_) {
    return true;
  }
}

export function buildSessionCookie(token, isSecure = true) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure ? "; Secure" : ""}`;
}

export function buildClearSessionCookie(isSecure = true) {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecure ? "; Secure" : ""}`;
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache"
  });
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function normalizeEmail(email) {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 200;
}

export function normalizeRoomSlug(slug) {
  if (!slug || typeof slug !== "string") return "";
  return slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

export function validateRoomSlug(slug) {
  if (!slug || slug.length < 3 || slug.length > 32) {
    return "Room code must be 3 to 32 characters (letters, numbers, hyphens).";
  }
  if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(slug)) {
    return "Room code can only use lowercase letters, numbers, and hyphens.";
  }
  if (RESERVED_SLUGS.has(slug)) {
    return `Room code "${slug}" is reserved. Choose another name.`;
  }
  return null;
}

export function getClientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown"
  );
}

export async function getPlatformSettings(db) {
  const defaults = {
    signupMode: "invite_only",
    defaultTrialSeconds: 3600
  };
  if (!db) return defaults;
  try {
    const res = await db.prepare("SELECT key, value FROM platform_settings").all();
    for (const row of res.results || []) {
      if (row.key === "signup_mode" && (row.value === "invite_only" || row.value === "open")) {
        defaults.signupMode = row.value;
      }
      if (row.key === "default_trial_seconds") {
        const parsed = parseInt(row.value, 10);
        if (!Number.isNaN(parsed) && parsed >= 0) defaults.defaultTrialSeconds = parsed;
      }
    }
  } catch (err) {
    console.error("getPlatformSettings error:", err);
  }
  return defaults;
}

export async function checkRateLimit(db, keys) {
  if (!db || !keys || keys.length === 0) return { blocked: false, retryAfterSec: 0 };
  const now = Date.now();
  let maxRetrySec = 0;
  for (const key of keys) {
    const row = await db.prepare("SELECT attempts, window_started_at, locked_until FROM auth_rate_limits WHERE key = ?")
      .bind(key).first();
    if (row && row.locked_until && row.locked_until > now) {
      const rem = Math.ceil((row.locked_until - now) / 1000);
      if (rem > maxRetrySec) maxRetrySec = rem;
    }
  }
  return { blocked: maxRetrySec > 0, retryAfterSec: maxRetrySec };
}

export async function recordFailedAttempt(db, keys) {
  if (!db || !keys || keys.length === 0) return { locked: false, retryAfterSec: 0 };
  const now = Date.now();
  let locked = false;
  for (const key of keys) {
    const row = await db.prepare("SELECT attempts, window_started_at, locked_until FROM auth_rate_limits WHERE key = ?")
      .bind(key).first();
    let attempts = 1;
    let windowStart = now;
    if (row && (now - (row.window_started_at || 0)) < RATE_LIMIT_WINDOW_MS) {
      attempts = (row.attempts || 0) + 1;
      windowStart = row.window_started_at;
    }
    const lockedUntil = attempts >= RATE_LIMIT_MAX_FAILURES ? (now + RATE_LIMIT_WINDOW_MS) : 0;
    if (lockedUntil > now) locked = true;
    await db.prepare(`
      INSERT INTO auth_rate_limits (key, attempts, window_started_at, locked_until)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        attempts = excluded.attempts,
        window_started_at = excluded.window_started_at,
        locked_until = excluded.locked_until
    `).bind(key, attempts, windowStart, lockedUntil).run();
  }
  return { locked, retryAfterSec: locked ? Math.ceil(RATE_LIMIT_WINDOW_MS / 1000) : 0 };
}

export async function clearRateLimit(db, keys) {
  if (!db || !keys || keys.length === 0) return;
  for (const key of keys) {
    await db.prepare("DELETE FROM auth_rate_limits WHERE key = ?").bind(key).run().catch(() => {});
  }
}

export function formatAccountPublic(account) {
  return {
    id: account.id,
    email: account.email,
    displayName: account.display_name,
    isAdmin: account.is_admin === 1,
    status: account.status,
    secondsRemaining: account.seconds_remaining,
    secondsUsedTotal: account.seconds_used_total,
    isUnlimited: account.is_unlimited === 1,
    createdAt: account.created_at
  };
}

export function formatRoomPublic(room) {
  return {
    slug: room.slug,
    displayName: room.display_name,
    defaultSourceLang: room.default_source_lang || "en",
    defaultTargetLang: room.default_target_lang || "es",
    contextPreset: room.context_preset || "general",
    customContext: room.custom_context || "",
    overlayStyle: room.overlay_style || "broadcast",
    overlayScale: typeof room.overlay_scale === "number" ? room.overlay_scale : 1.0
  };
}

export async function createSession(db, accountId) {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  await db.prepare(`
    INSERT INTO sessions (token_hash, account_id, expires_at)
    VALUES (?, ?, ?)
  `).bind(tokenHash, accountId, expiresAt).run();
  return { token, tokenHash, expiresAt };
}

export async function getSessionContext(request, env) {
  if (!env || !env.DB) return null;
  const cookies = parseCookies(request);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken || rawToken.length < 32) return null;

  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const row = await env.DB.prepare(`
    SELECT
      s.token_hash, s.expires_at,
      a.id, a.email, a.display_name, a.is_admin, a.status,
      a.seconds_remaining, a.seconds_used_total, a.is_unlimited, a.created_at
    FROM sessions s
    JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ?
    LIMIT 1
  `).bind(tokenHash).first();

  if (!row) return null;
  if (row.expires_at <= now) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run().catch(() => {});
    return null;
  }
  if (row.status !== "active") {
    return null;
  }

  const roomsRes = await env.DB.prepare(`
    SELECT slug, account_id, display_name, default_source_lang, default_target_lang,
           context_preset, custom_context, overlay_style, overlay_scale
    FROM rooms
    WHERE account_id = ?
    ORDER BY created_at ASC
  `).bind(row.id).all();

  env.DB.prepare("UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE token_hash = ?")
    .bind(tokenHash).run().catch(() => {});

  return {
    tokenHash,
    account: row,
    rooms: roomsRes.results || []
  };
}

export async function getRoomBySlug(db, slug) {
  if (!db || !slug) return null;
  return await db.prepare(`
    SELECT slug, account_id, display_name, default_source_lang, default_target_lang,
           context_preset, custom_context, overlay_style, overlay_scale
    FROM rooms
    WHERE slug = ?
    LIMIT 1
  `).bind(slug.toLowerCase()).first();
}

export function canOperateRoom(session, room) {
  if (!session || !session.account || !room) return false;
  if (session.account.status !== "active") return false;
  if (session.account.is_admin === 1) return true;
  return room.account_id === session.account.id;
}

export function computeWavBilledSeconds(byteLength) {
  const pcmBytes = Math.max(0, (byteLength || 0) - 44);
  return Math.max(1, Math.round(pcmBytes / 32000));
}

export function hasAvailableQuota(account) {
  if (!account) return false;
  if (account.is_unlimited === 1) return true;
  return (account.seconds_remaining || 0) > 0;
}

export async function deductTranscriptionSeconds(db, accountId, roomSlug, billedSeconds) {
  const sec = Math.max(1, Math.round(billedSeconds || 1));
  if (!db || !accountId) {
    return { billedSeconds: sec, secondsRemaining: 0, secondsUsedTotal: sec, isUnlimited: false };
  }
  const acct = await db.prepare("SELECT seconds_remaining, seconds_used_total, is_unlimited FROM accounts WHERE id = ?")
    .bind(accountId).first();
  if (!acct) {
    return { billedSeconds: sec, secondsRemaining: 0, secondsUsedTotal: sec, isUnlimited: false };
  }

  if (acct.is_unlimited === 1) {
    await db.prepare(`
      UPDATE accounts
      SET seconds_used_total = seconds_used_total + ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(sec, accountId).run();
  } else {
    await db.prepare(`
      UPDATE accounts
      SET seconds_remaining = MAX(0, seconds_remaining - ?),
          seconds_used_total = seconds_used_total + ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(sec, sec, accountId).run();
  }

  await db.prepare(`
    INSERT INTO usage_ledger (id, account_id, room_slug, delta_seconds, reason)
    VALUES (?, ?, ?, ?, 'transcribe')
  `).bind(generateId("use"), accountId, roomSlug || null, -sec).run().catch((err) => {
    console.error("usage_ledger insert failed:", err);
  });

  const updated = await db.prepare("SELECT seconds_remaining, seconds_used_total, is_unlimited FROM accounts WHERE id = ?")
    .bind(accountId).first();
  return {
    billedSeconds: sec,
    secondsRemaining: updated ? updated.seconds_remaining : Math.max(0, (acct.seconds_remaining || 0) - sec),
    secondsUsedTotal: updated ? updated.seconds_used_total : (acct.seconds_used_total || 0) + sec,
    isUnlimited: updated ? updated.is_unlimited === 1 : acct.is_unlimited === 1
  };
}

function generateInviteCodeString() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += alphabet[bytes[i] % alphabet.length];
  }
  return `SL-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

async function requireAdmin(request, env) {
  const session = await getSessionContext(request, env);
  if (session && session.account && session.account.is_admin === 1 && session.account.status === "active") {
    return { ok: true, session, viaSecret: false };
  }
  const secretHeader = request.headers.get("X-Admin-Bootstrap-Secret") || "";
  if (env.ADMIN_BOOTSTRAP_SECRET && secretHeader && timingSafeEqual(secretHeader, env.ADMIN_BOOTSTRAP_SECRET)) {
    return { ok: true, session: null, viaSecret: true };
  }
  return { ok: false };
}

export async function handleAuthAndAdminRoutes(request, env, url) {
  const db = env.DB;
  const secure = isSecureRequest(request);

  // --- Public room info for /live and /overlay ---
  if (url.pathname.startsWith("/api/rooms/") && request.method === "GET") {
    const rawSlug = decodeURIComponent(url.pathname.slice("/api/rooms/".length)).split("/")[0];
    const slug = normalizeRoomSlug(rawSlug);
    if (!slug) return jsonResponse({ ok: false, error: "Invalid room code" }, 400);
    const room = await getRoomBySlug(db, slug);
    if (!room) return jsonResponse({ ok: false, error: "Room not found" }, 404);
    return jsonResponse({ ok: true, room: formatRoomPublic(room) }, 200);
  }

  // --- GET /api/auth/me ---
  if (url.pathname === "/api/auth/me" && request.method === "GET") {
    const settings = await getPlatformSettings(db);
    const session = await getSessionContext(request, env);
    if (!session) {
      return jsonResponse({
        ok: true,
        authenticated: false,
        signupMode: settings.signupMode,
        defaultTrialMinutes: Math.round(settings.defaultTrialSeconds / 60)
      }, 200);
    }
    return jsonResponse({
      ok: true,
      authenticated: true,
      signupMode: settings.signupMode,
      account: formatAccountPublic(session.account),
      rooms: session.rooms.map(formatRoomPublic)
    }, 200);
  }

  // --- POST /api/auth/register ---
  if (url.pathname === "/api/auth/register" && request.method === "POST") {
    try {
      const body = await request.json();
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const displayName = String(body.displayName || body.display_name || "").trim().slice(0, 80);
      const roomSlug = normalizeRoomSlug(body.roomSlug || body.room_slug || body.room || "");
      const roomDisplayName = String(body.roomName || body.room_name || displayName || roomSlug).trim().slice(0, 80);
      const inviteCodeRaw = String(body.inviteCode || body.invite_code || "").trim().toUpperCase();
      const bootstrapSecret = String(body.adminBootstrapSecret || body.admin_bootstrap_secret || "").trim();

      if (!isValidEmail(email)) {
        return jsonResponse({ ok: false, error: "Please enter a valid email address." }, 400);
      }
      if (password.length < 8 || password.length > 128) {
        return jsonResponse({ ok: false, error: "Password must be at least 8 characters." }, 400);
      }
      if (!displayName) {
        return jsonResponse({ ok: false, error: "Display name or organization name is required." }, 400);
      }
      const slugErr = validateRoomSlug(roomSlug);
      if (slugErr) {
        return jsonResponse({ ok: false, error: slugErr }, 400);
      }

      const ip = getClientIp(request);
      const rl = await checkRateLimit(db, [`reg_ip:${ip}`]);
      if (rl.blocked) {
        return jsonResponse({ ok: false, error: "Too many attempts. Please wait and try again." }, 429, {
          "Retry-After": String(rl.retryAfterSec)
        });
      }

      const isAdminBootstrap = Boolean(
        env.ADMIN_BOOTSTRAP_SECRET &&
        bootstrapSecret &&
        timingSafeEqual(bootstrapSecret, env.ADMIN_BOOTSTRAP_SECRET)
      );

      const settings = await getPlatformSettings(db);
      let trialSeconds = settings.defaultTrialSeconds;
      let matchedInvite = null;

      if (!isAdminBootstrap && settings.signupMode === "invite_only") {
        if (!inviteCodeRaw) {
          return jsonResponse({ ok: false, error: "An invite code is required to create an account right now." }, 403);
        }
        matchedInvite = await db.prepare(`
          SELECT code, trial_seconds, max_uses, uses_count, is_active, expires_at
          FROM invite_codes
          WHERE UPPER(code) = ?
          LIMIT 1
        `).bind(inviteCodeRaw).first();
        if (
          !matchedInvite ||
          matchedInvite.is_active !== 1 ||
          matchedInvite.uses_count >= matchedInvite.max_uses ||
          (matchedInvite.expires_at && matchedInvite.expires_at <= Date.now())
        ) {
          await recordFailedAttempt(db, [`reg_ip:${ip}`]);
          return jsonResponse({ ok: false, error: "Invite code is invalid, expired, or already used." }, 403);
        }
        if (typeof matchedInvite.trial_seconds === "number" && matchedInvite.trial_seconds >= 0) {
          trialSeconds = matchedInvite.trial_seconds;
        }
      }

      const existingEmail = await db.prepare("SELECT id FROM accounts WHERE email = ? LIMIT 1").bind(email).first();
      if (existingEmail) {
        return jsonResponse({ ok: false, error: "An account with that email already exists." }, 409);
      }
      const existingRoom = await db.prepare("SELECT slug FROM rooms WHERE slug = ? LIMIT 1").bind(roomSlug).first();
      if (existingRoom) {
        return jsonResponse({ ok: false, error: `Room code "${roomSlug}" is already taken.` }, 409);
      }

      if (matchedInvite) {
        const inc = await db.prepare(`
          UPDATE invite_codes
          SET uses_count = uses_count + 1
          WHERE code = ? AND is_active = 1 AND uses_count < max_uses
        `).bind(matchedInvite.code).run();
        if (!inc.meta || inc.meta.changes === 0) {
          return jsonResponse({ ok: false, error: "Invite code was just exhausted." }, 409);
        }
      }

      const accountId = generateId("acct");
      const passwordHash = await hashPassword(password);
      const isAdminVal = isAdminBootstrap ? 1 : 0;
      const isUnlimitedVal = isAdminBootstrap ? 1 : 0;

      await db.prepare(`
        INSERT INTO accounts (id, email, display_name, password_hash, is_admin, status, seconds_remaining, seconds_used_total, is_unlimited)
        VALUES (?, ?, ?, ?, ?, 'active', ?, 0, ?)
      `).bind(accountId, email, displayName, passwordHash, isAdminVal, trialSeconds, isUnlimitedVal).run();

      await db.prepare(`
        INSERT INTO rooms (slug, account_id, display_name, default_source_lang, default_target_lang, context_preset, custom_context, overlay_style, overlay_scale)
        VALUES (?, ?, ?, 'en', 'es', 'general', '', 'broadcast', 1.0)
      `).bind(roomSlug, accountId, roomDisplayName).run();

      await db.prepare(`
        INSERT INTO usage_ledger (id, account_id, room_slug, delta_seconds, reason)
        VALUES (?, ?, ?, ?, 'trial_grant')
      `).bind(generateId("use"), accountId, roomSlug, trialSeconds).run();

      const session = await createSession(db, accountId);
      const accountRow = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first();
      const roomRow = await getRoomBySlug(db, roomSlug);

      return jsonResponse({
        ok: true,
        account: formatAccountPublic(accountRow),
        rooms: roomRow ? [formatRoomPublic(roomRow)] : []
      }, 201, {
        "Set-Cookie": buildSessionCookie(session.token, secure)
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Registration failed" }, 400);
    }
  }

  // --- POST /api/auth/login ---
  if (url.pathname === "/api/auth/login" && request.method === "POST") {
    try {
      const body = await request.json();
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const ip = getClientIp(request);
      const rlKeys = [`ip:${ip}`];
      if (email) rlKeys.push(`email:${email}`);

      const rl = await checkRateLimit(db, rlKeys);
      if (rl.blocked) {
        return jsonResponse({
          ok: false,
          code: "RATE_LIMITED",
          error: `Too many failed sign-in attempts. Try again in ${Math.ceil(rl.retryAfterSec / 60)} minute(s).`
        }, 429, { "Retry-After": String(rl.retryAfterSec) });
      }

      if (!email || !password) {
        return jsonResponse({ ok: false, error: "Email and password are required." }, 400);
      }

      const acct = await db.prepare("SELECT * FROM accounts WHERE email = ? LIMIT 1").bind(email).first();
      const valid = acct ? await verifyPassword(password, acct.password_hash) : false;

      if (!acct || !valid) {
        const failRes = await recordFailedAttempt(db, rlKeys);
        if (failRes.locked) {
          return jsonResponse({
            ok: false,
            code: "RATE_LIMITED",
            error: "Too many failed sign-in attempts. Account login temporarily locked for 15 minutes."
          }, 429, { "Retry-After": String(failRes.retryAfterSec) });
        }
        return jsonResponse({ ok: false, error: "Invalid email or password." }, 401);
      }

      if (acct.status !== "active") {
        return jsonResponse({ ok: false, error: "This account has been suspended. Contact the administrator." }, 403);
      }

      await clearRateLimit(db, rlKeys);
      const session = await createSession(db, acct.id);
      const roomsRes = await db.prepare("SELECT * FROM rooms WHERE account_id = ? ORDER BY created_at ASC")
        .bind(acct.id).all();

      return jsonResponse({
        ok: true,
        account: formatAccountPublic(acct),
        rooms: (roomsRes.results || []).map(formatRoomPublic)
      }, 200, {
        "Set-Cookie": buildSessionCookie(session.token, secure)
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Sign-in failed" }, 400);
    }
  }

  // --- POST /api/auth/logout ---
  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    const cookies = parseCookies(request);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken && db) {
      const tokenHash = await sha256Hex(rawToken);
      await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run().catch(() => {});
    }
    return jsonResponse({ ok: true }, 200, {
      "Set-Cookie": buildClearSessionCookie(secure)
    });
  }

  // --- POST /api/auth/reset-password ---
  if (url.pathname === "/api/auth/reset-password" && request.method === "POST") {
    try {
      const body = await request.json();
      const token = String(body.token || "").trim();
      const newPassword = String(body.password || "");
      if (!token) return jsonResponse({ ok: false, error: "Reset token is required." }, 400);
      if (newPassword.length < 8 || newPassword.length > 128) {
        return jsonResponse({ ok: false, error: "New password must be at least 8 characters." }, 400);
      }
      const tokenHash = await sha256Hex(token);
      const resetRow = await db.prepare(`
        SELECT token_hash, account_id, expires_at, used_at
        FROM password_resets
        WHERE token_hash = ?
        LIMIT 1
      `).bind(tokenHash).first();
      if (!resetRow || resetRow.used_at || resetRow.expires_at <= Date.now()) {
        return jsonResponse({ ok: false, error: "Reset link is invalid or has expired." }, 400);
      }

      const passwordHash = await hashPassword(newPassword);
      await db.prepare("UPDATE accounts SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(passwordHash, resetRow.account_id).run();
      await db.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ?")
        .bind(Date.now(), tokenHash).run();
      await db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(resetRow.account_id).run();

      const acct = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(resetRow.account_id).first();
      if (!acct || acct.status !== "active") {
        return jsonResponse({ ok: true, message: "Password updated." }, 200);
      }
      const session = await createSession(db, acct.id);
      const roomsRes = await db.prepare("SELECT * FROM rooms WHERE account_id = ? ORDER BY created_at ASC")
        .bind(acct.id).all();

      return jsonResponse({
        ok: true,
        account: formatAccountPublic(acct),
        rooms: (roomsRes.results || []).map(formatRoomPublic)
      }, 200, {
        "Set-Cookie": buildSessionCookie(session.token, secure)
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Reset failed" }, 400);
    }
  }

  // --- POST /api/admin/bootstrap ---
  if (url.pathname === "/api/admin/bootstrap" && request.method === "POST") {
    try {
      if (!env.ADMIN_BOOTSTRAP_SECRET) {
        return jsonResponse({ ok: false, error: "ADMIN_BOOTSTRAP_SECRET is not configured on this Worker." }, 503);
      }
      const body = await request.json();
      const secret = String(body.secret || "").trim();
      if (!timingSafeEqual(secret, env.ADMIN_BOOTSTRAP_SECRET)) {
        const ip = getClientIp(request);
        await recordFailedAttempt(db, [`admin_ip:${ip}`]);
        return jsonResponse({ ok: false, error: "Invalid bootstrap secret." }, 401);
      }
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const displayName = String(body.displayName || "Platform Admin").trim().slice(0, 80);
      const roomSlug = normalizeRoomSlug(body.roomSlug || "main");
      if (!isValidEmail(email)) return jsonResponse({ ok: false, error: "Valid admin email required." }, 400);
      if (password.length < 8) return jsonResponse({ ok: false, error: "Password must be at least 8 characters." }, 400);

      let acct = await db.prepare("SELECT * FROM accounts WHERE email = ? LIMIT 1").bind(email).first();
      if (acct) {
        const passwordHash = await hashPassword(password);
        await db.prepare(`
          UPDATE accounts
          SET is_admin = 1, is_unlimited = 1, status = 'active', password_hash = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(passwordHash, acct.id).run();
        acct = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(acct.id).first();
      } else {
        const slugErr = validateRoomSlug(roomSlug);
        if (slugErr) return jsonResponse({ ok: false, error: slugErr }, 400);
        const existingRoom = await db.prepare("SELECT slug FROM rooms WHERE slug = ? LIMIT 1").bind(roomSlug).first();
        if (existingRoom) return jsonResponse({ ok: false, error: `Room "${roomSlug}" is already taken.` }, 409);

        const accountId = generateId("acct");
        const passwordHash = await hashPassword(password);
        await db.prepare(`
          INSERT INTO accounts (id, email, display_name, password_hash, is_admin, status, seconds_remaining, seconds_used_total, is_unlimited)
          VALUES (?, ?, ?, ?, 1, 'active', 36000, 0, 1)
        `).bind(accountId, email, displayName, passwordHash).run();
        await db.prepare(`
          INSERT INTO rooms (slug, account_id, display_name, default_source_lang, default_target_lang, context_preset, custom_context, overlay_style, overlay_scale)
          VALUES (?, ?, ?, 'en', 'es', 'general', '', 'broadcast', 1.0)
        `).bind(roomSlug, accountId, displayName).run();
        acct = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first();
      }

      const session = await createSession(db, acct.id);
      const roomsRes = await db.prepare("SELECT * FROM rooms WHERE account_id = ? ORDER BY created_at ASC")
        .bind(acct.id).all();
      return jsonResponse({
        ok: true,
        account: formatAccountPublic(acct),
        rooms: (roomsRes.results || []).map(formatRoomPublic)
      }, 200, {
        "Set-Cookie": buildSessionCookie(session.token, secure)
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Bootstrap failed" }, 400);
    }
  }

  // --- Admin Protected Endpoints (/api/admin/*) ---
  if (url.pathname.startsWith("/api/admin/")) {
    const auth = await requireAdmin(request, env);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: "Admin authentication required." }, 403);
    }

    // GET /api/admin/overview
    if (url.pathname === "/api/admin/overview" && request.method === "GET") {
      const settings = await getPlatformSettings(db);
      const accountsRes = await db.prepare(`
        SELECT id, email, display_name, is_admin, status, seconds_remaining, seconds_used_total, is_unlimited, created_at
        FROM accounts
        ORDER BY created_at DESC
      `).all();
      const roomsRes = await db.prepare("SELECT slug, account_id, display_name, default_source_lang, default_target_lang, context_preset FROM rooms").all();
      const invitesRes = await db.prepare(`
        SELECT code, label, trial_seconds, max_uses, uses_count, is_active, expires_at, created_by, created_at
        FROM invite_codes
        ORDER BY created_at DESC
      `).all();
      const ledgerRes = await db.prepare(`
        SELECT u.id, u.account_id, a.email, u.room_slug, u.delta_seconds, u.reason, u.created_at
        FROM usage_ledger u
        LEFT JOIN accounts a ON a.id = u.account_id
        ORDER BY u.created_at DESC
        LIMIT 50
      `).all();

      const roomsByAcct = new Map();
      for (const r of roomsRes.results || []) {
        if (!roomsByAcct.has(r.account_id)) roomsByAcct.set(r.account_id, []);
        roomsByAcct.get(r.account_id).push(r);
      }

      const accounts = (accountsRes.results || []).map(a => ({
        ...formatAccountPublic(a),
        rooms: (roomsByAcct.get(a.id) || []).map(formatRoomPublic)
      }));

      return jsonResponse({
        ok: true,
        settings,
        accounts,
        invites: invitesRes.results || [],
        ledger: ledgerRes.results || []
      }, 200);
    }

    // POST /api/admin/settings
    if (url.pathname === "/api/admin/settings" && request.method === "POST") {
      const body = await request.json();
      if (body.signupMode === "invite_only" || body.signupMode === "open") {
        await db.prepare(`
          INSERT INTO platform_settings (key, value, updated_at)
          VALUES ('signup_mode', ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).bind(body.signupMode).run();
      }
      if (body.defaultTrialMinutes !== undefined) {
        const mins = Math.max(0, Math.min(1440, parseInt(body.defaultTrialMinutes, 10) || 0));
        await db.prepare(`
          INSERT INTO platform_settings (key, value, updated_at)
          VALUES ('default_trial_seconds', ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).bind(String(mins * 60)).run();
      }
      const settings = await getPlatformSettings(db);
      return jsonResponse({ ok: true, settings }, 200);
    }

    // POST /api/admin/invites
    if (url.pathname === "/api/admin/invites" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const code = (body.code ? String(body.code).trim().toUpperCase().replace(/[^A-Z0-9-]/g, "") : generateInviteCodeString());
      if (code.length < 4 || code.length > 32) {
        return jsonResponse({ ok: false, error: "Invite code must be 4-32 characters." }, 400);
      }
      const label = String(body.label || "").trim().slice(0, 80);
      const maxUses = Math.max(1, Math.min(1000, parseInt(body.maxUses || 1, 10) || 1));
      const trialMinutes = Math.max(0, Math.min(10000, parseInt(body.trialMinutes !== undefined ? body.trialMinutes : 60, 10) || 0));
      const expiresHours = body.expiresHours ? parseInt(body.expiresHours, 10) : null;
      const expiresAt = expiresHours && expiresHours > 0 ? Date.now() + expiresHours * 3600 * 1000 : null;
      const createdBy = auth.session ? auth.session.account.email : "bootstrap_secret";

      await db.prepare(`
        INSERT INTO invite_codes (code, label, trial_seconds, max_uses, uses_count, is_active, expires_at, created_by)
        VALUES (?, ?, ?, ?, 0, 1, ?, ?)
      `).bind(code, label, trialMinutes * 60, maxUses, expiresAt, createdBy).run();

      return jsonResponse({
        ok: true,
        invite: {
          code,
          label,
          trial_seconds: trialMinutes * 60,
          max_uses: maxUses,
          uses_count: 0,
          is_active: 1,
          expires_at: expiresAt,
          inviteUrl: `${url.origin}/booth?invite=${encodeURIComponent(code)}`
        }
      }, 201);
    }

    // POST /api/admin/invites/deactivate
    if (url.pathname === "/api/admin/invites/deactivate" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const code = String(body.code || "").trim().toUpperCase();
      if (!code) return jsonResponse({ ok: false, error: "code required" }, 400);
      await db.prepare("UPDATE invite_codes SET is_active = 0 WHERE UPPER(code) = ?").bind(code).run();
      return jsonResponse({ ok: true, code }, 200);
    }

    // Account mutations: /api/admin/accounts/:id/:action
    const acctMatch = url.pathname.match(/^\/api\/admin\/accounts\/([^/]+)\/([^/]+)$/);
    if (acctMatch && request.method === "POST") {
      const accountId = decodeURIComponent(acctMatch[1]);
      const action = acctMatch[2];
      const target = await db.prepare("SELECT * FROM accounts WHERE id = ? LIMIT 1").bind(accountId).first();
      if (!target) return jsonResponse({ ok: false, error: "Account not found" }, 404);
      const body = await request.json().catch(() => ({}));

      if (action === "topup") {
        let deltaSeconds = 0;
        if (typeof body.setSeconds === "number" && body.setSeconds >= 0) {
          const nextSec = Math.round(body.setSeconds);
          deltaSeconds = nextSec - (target.seconds_remaining || 0);
          await db.prepare("UPDATE accounts SET seconds_remaining = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(nextSec, accountId).run();
        } else {
          const minutes = parseInt(body.minutes, 10);
          if (Number.isNaN(minutes) || minutes === 0) {
            return jsonResponse({ ok: false, error: "Valid minutes required" }, 400);
          }
          deltaSeconds = minutes * 60;
          await db.prepare("UPDATE accounts SET seconds_remaining = MAX(0, seconds_remaining + ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(deltaSeconds, accountId).run();
        }
        await db.prepare(`
          INSERT INTO usage_ledger (id, account_id, room_slug, delta_seconds, reason)
          VALUES (?, ?, NULL, ?, 'admin_topup')
        `).bind(generateId("use"), accountId, deltaSeconds).run();
        const updated = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first();
        return jsonResponse({ ok: true, account: formatAccountPublic(updated) }, 200);
      }

      if (action === "unlimited") {
        const nextVal = body.isUnlimited ? 1 : 0;
        await db.prepare("UPDATE accounts SET is_unlimited = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
          .bind(nextVal, accountId).run();
        const updated = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first();
        return jsonResponse({ ok: true, account: formatAccountPublic(updated) }, 200);
      }

      if (action === "status") {
        const nextStatus = body.status === "suspended" ? "suspended" : "active";
        await db.prepare("UPDATE accounts SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
          .bind(nextStatus, accountId).run();
        if (nextStatus === "suspended") {
          await db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(accountId).run();
        }
        const updated = await db.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first();
        return jsonResponse({ ok: true, account: formatAccountPublic(updated) }, 200);
      }

      if (action === "reset-link") {
        const rawToken = randomHex(24);
        const tokenHash = await sha256Hex(rawToken);
        const expiresAt = Date.now() + PASSWORD_RESET_TTL_MS;
        await db.prepare(`
          INSERT INTO password_resets (token_hash, account_id, expires_at)
          VALUES (?, ?, ?)
        `).bind(tokenHash, accountId, expiresAt).run();
        return jsonResponse({
          ok: true,
          resetUrl: `${url.origin}/booth?reset=${encodeURIComponent(rawToken)}`,
          expiresAt
        }, 200);
      }

      if (action === "delete") {
        if (auth.session && auth.session.account.id === accountId) {
          return jsonResponse({ ok: false, error: "Cannot delete your own active admin account." }, 400);
        }
        await db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(accountId).run();
        await db.prepare("DELETE FROM password_resets WHERE account_id = ?").bind(accountId).run();
        await db.prepare("DELETE FROM usage_ledger WHERE account_id = ?").bind(accountId).run();
        await db.prepare("DELETE FROM rooms WHERE account_id = ?").bind(accountId).run();
        await db.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId).run();
        return jsonResponse({ ok: true, deletedId: accountId }, 200);
      }
    }

    return jsonResponse({ ok: false, error: "Admin endpoint not found" }, 404);
  }

  return null;
}
