import { getSessionContext, jsonResponse } from "./auth.js";

const TG_COOKIE_NAME = "sl_tg_session";
const LIVE_ALERT_COOLDOWN_MS = 30 * 60 * 1000; // 1 live alert per 30 mins max
const PASSCODE_RATE_WINDOW_MS = 15 * 60 * 1000;
const PASSCODE_MAX_ATTEMPTS = 5;

const BOT_UA_PATTERN = /(TelegramBot|WhatsApp|Slackbot|facebookexternalhit|Twitterbot|Discordbot|LinkedInBot|Googlebot|bingbot|crawler|spider|preview)/i;

let tgTablesReady = false;
const memoryAlertTimestamps = new Map();

async function ensureTgTables(db) {
  if (!db || tgTablesReady) return;
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS tg_booth_sessions (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        room TEXT NOT NULL DEFAULT 'calvary',
        ip TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        token_hash TEXT,
        poll_secret_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        tg_message_id INTEGER,
        last_live_alert_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS platform_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS tg_rate_limits (
        ip TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        window_start INTEGER NOT NULL
      )
    `)
  ]);
  tgTablesReady = true;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(byteLen = 16) {
  const arr = new Uint8Array(byteLen);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}

async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

function getSigningSecret(env) {
  return `${env.ADMIN_BOOTSTRAP_SECRET || "sl_fallback"}:${env.TELEGRAM_BOT_TOKEN || "tg_fallback"}`;
}

async function hmacHex(env, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(getSigningSecret(env)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return bytesToHex(new Uint8Array(sig)).slice(0, 32);
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function buildSignedActionUrl(origin, env, act, id, ttlSec = 7 * 86400) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = await hmacHex(env, `${act}|${id}|${exp}`);
  return `${origin}/api/tg-act?act=${encodeURIComponent(act)}&id=${encodeURIComponent(id)}&exp=${exp}&sig=${sig}`;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch (_) {
        out[k] = v;
      }
    }
  }
  return out;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function checkAndIncrementRateLimit(db, key, maxCount, windowMs) {
  const now = Date.now();
  const rl = await db.prepare("SELECT count, window_start FROM tg_rate_limits WHERE ip = ?").bind(key).first();
  if (rl && now - rl.window_start < windowMs) {
    if (rl.count >= maxCount) return false;
    await db.prepare("UPDATE tg_rate_limits SET count = count + 1 WHERE ip = ?").bind(key).run();
    return true;
  }
  await db.prepare("INSERT OR REPLACE INTO tg_rate_limits (ip, count, window_start) VALUES (?, 1, ?)").bind(key, now).run();
  return true;
}

async function clearRateLimit(db, key) {
  await db.prepare("DELETE FROM tg_rate_limits WHERE ip = ?").bind(key).run().catch(() => {});
}

async function sendTelegramMessage(env, text, inlineKeyboard = null) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    return { ok: false, error: "Telegram credentials not configured" };
  }
  const payload = {
    chat_id: env.TELEGRAM_CHAT_ID,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true
  };
  if (inlineKeyboard) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return res.json().catch(() => ({ ok: false }));
}

async function editTelegramMessage(env, messageId, text, inlineKeyboard = null) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID || !messageId) return;
  const payload = {
    chat_id: env.TELEGRAM_CHAT_ID,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true
  };
  if (inlineKeyboard) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/editMessageText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

export async function isServiceKilled(env) {
  if (!env.DB) return false;
  await ensureTgTables(env.DB);
  const row = await env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'service_killed'").first();
  return Boolean(row && row.value === "1");
}

export async function verifyBoothAccess(request, env) {
  if (!env.DB) return null;
  await ensureTgTables(env.DB);
  if (await isServiceKilled(env)) return null;

  const cookies = parseCookies(request.headers.get("Cookie") || "");
  const tgToken = cookies[TG_COOKIE_NAME];
  if (tgToken) {
    const tokenHash = await sha256Hex(tgToken);
    const now = Date.now();
    const row = await env.DB.prepare(
      "SELECT id, label, room, last_live_alert_at, expires_at FROM tg_booth_sessions WHERE token_hash = ? AND status = 'approved' AND expires_at > ? LIMIT 1"
    ).bind(tokenHash, now).first();
    if (row) {
      return {
        type: "telegram",
        sessionId: row.id,
        label: row.label,
        room: row.room,
        lastLiveAlertAt: row.last_live_alert_at || 0
      };
    }
  }

  // Fallback: also honor existing owner account session cookie if present
  const acctSession = await getSessionContext(request, env).catch(() => null);
  if (acctSession && acctSession.account) {
    return {
      type: "account",
      sessionId: "owner_" + acctSession.account.id,
      label: acctSession.account.displayName || acctSession.account.email,
      room: "calvary",
      lastLiveAlertAt: 0
    };
  }

  return null;
}

export async function notifyLiveStreamStart(env, requestUrl, accessCtx, room, lang) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID || !accessCtx) return;
  const now = Date.now();
  const key = accessCtx.sessionId || "default";
  const prevMem = memoryAlertTimestamps.get(key) || 0;
  if (now - prevMem < LIVE_ALERT_COOLDOWN_MS) return;

  if (accessCtx.type === "telegram" && env.DB) {
    const row = await env.DB.prepare("SELECT last_live_alert_at FROM tg_booth_sessions WHERE id = ?")
      .bind(accessCtx.sessionId).first();
    if (row && now - (row.last_live_alert_at || 0) < LIVE_ALERT_COOLDOWN_MS) {
      memoryAlertTimestamps.set(key, row.last_live_alert_at);
      return;
    }
    await env.DB.prepare("UPDATE tg_booth_sessions SET last_live_alert_at = ? WHERE id = ?")
      .bind(now, accessCtx.sessionId).run().catch(() => {});
  }
  memoryAlertTimestamps.set(key, now);

  const origin = new URL(requestUrl).origin;
  const killAllUrl = await buildSignedActionUrl(origin, env, "killall", room || "calvary", 7 * 86400);
  const buttons = [];
  if (accessCtx.type === "telegram") {
    const revokeUrl = await buildSignedActionUrl(origin, env, "revoke", accessCtx.sessionId, 7 * 86400);
    buttons.push([{ text: "🛑 Stop & Revoke This Booth", url: revokeUrl }]);
  }
  buttons.push([{ text: "🔒 Kill Entire Service (Lockdown)", url: killAllUrl }]);

  const timeStr = new Date().toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
  const msg =
    `🎙️ <b>Spoken Light is LIVE</b>\n` +
    `👤 <b>Booth:</b> ${escapeHtml(accessCtx.label)}\n` +
    `🏠 <b>Room:</b> <code>${escapeHtml(room || "calvary")}</code> • <b>Lang:</b> <code>${escapeHtml((lang || "es").toUpperCase())}</code>\n` +
    `🕒 <b>Started:</b> ${escapeHtml(timeStr)} CT`;

  await sendTelegramMessage(env, msg, buttons);
}

export async function checkDailySpendAlert(env, originUrl = "https://spokenlight.dondlingergc.com") {
  if (!env || !env.DB || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  try {
    await ensureTgTables(env.DB);
    const todayKey = new Date().toISOString().slice(0, 10);
    const [lastAlertRow, thresholdRow, spendRow] = await env.DB.batch([
      env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'last_spend_alert_date'"),
      env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'daily_spend_alert_usd'"),
      env.DB.prepare("SELECT COALESCE(SUM(estimated_cost_usd), 0) AS total_usd, COALESCE(SUM(active_audio_seconds), 0) AS total_sec FROM usage_ledger WHERE date(created_at) = date('now')")
    ]);

    const lastDate = lastAlertRow?.results?.[0]?.value || "";
    if (lastDate === todayKey) return;

    const thresholdUsd = Math.max(0.5, parseFloat(thresholdRow?.results?.[0]?.value || "2.0") || 2.0);
    const totalUsd = Number(spendRow?.results?.[0]?.total_usd || 0);
    const totalMin = Math.round((Number(spendRow?.results?.[0]?.total_sec || 0) / 60) * 10) / 10;
    if (totalUsd < thresholdUsd) return;

    await env.DB.prepare(
      "INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES ('last_spend_alert_date', ?, CURRENT_TIMESTAMP)"
    ).bind(todayKey).run();

    const origin = originUrl.startsWith("http") ? new URL(originUrl).origin : "https://spokenlight.dondlingergc.com";
    const killAllUrl = await buildSignedActionUrl(origin, env, "killall", "calvary", 7 * 86400);
    const msg =
      `⚠️ <b>Spoken Light Daily Spend Alert</b>\n` +
      `💵 <b>Today's Est. AI Spend:</b> <code>$${totalUsd.toFixed(2)}</code> (threshold $${thresholdUsd.toFixed(2)})\n` +
      `⏱️ <b>Active Audio Today:</b> <code>${totalMin} min</code>\n` +
      `📊 Check <code>${escapeHtml(origin)}/stats</code> or lock down below.`;

    await sendTelegramMessage(env, msg, [[{ text: "🔒 Kill Entire Service (Lockdown)", url: killAllUrl }]]);
  } catch (err) {
    console.warn("Daily spend alert check skipped:", err?.message || err);
  }
}

async function forceStopRoom(env, roomSlug) {
  if (!env.CAPTION_DO || !roomSlug) return;
  try {
    const id = env.CAPTION_DO.idFromName(`tenant_${roomSlug}`);
    const stub = env.CAPTION_DO.get(id);
    await stub.fetch(new Request("http://internal/internal/force-stop", { method: "POST" }));
  } catch (_) {}
}

function htmlActionCard(title, detail, color = "#10b981") {
  return new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Spoken Light Control</title>
<style>
  body { margin:0; min-height:100dvh; display:flex; align-items:center; justify-content:center; background:#070b14; color:#f8fafc; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; padding:20px; }
  .box { max-width:380px; width:100%; background:#0f172a; border:1.5px solid ${color}; border-radius:16px; padding:26px 22px; text-align:center; box-shadow:0 12px 36px rgba(0,0,0,0.5); }
  h1 { margin:0 0 10px 0; font-size:1.25rem; }
  p { margin:0 0 18px 0; font-size:0.92rem; color:#94a3b8; line-height:1.5; }
  a, button { display:inline-block; background:#1e293b; color:#fff; border:1px solid #334155; border-radius:9px; padding:10px 18px; font-weight:700; font-size:0.9rem; text-decoration:none; cursor:pointer; }
</style></head>
<body><div class="box">
  <h1>${title}</h1>
  <p>${detail}</p>
  <button onclick="window.close()">Done (Close Tab)</button>
</div></body></html>`, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export async function handleTelegramGateRoutes(request, env, url) {
  await ensureTgTables(env.DB);
  const origin = url.origin;

  // 1. Check current booth access status
  if (url.pathname === "/api/tg-auth/status" && request.method === "GET") {
    const killed = await isServiceKilled(env);
    if (killed) {
      return jsonResponse({ ok: true, authenticated: false, killed: true });
    }
    const access = await verifyBoothAccess(request, env);
    if (access) {
      return jsonResponse({ ok: true, authenticated: true, killed: false, label: access.label });
    }
    return jsonResponse({ ok: true, authenticated: false, killed: false });
  }

  // 2. Submit Telegram approval request from Sound Booth
  if (url.pathname === "/api/tg-auth/request" && request.method === "POST") {
    if (await isServiceKilled(env)) {
      return jsonResponse({ ok: false, error: "Spoken Light is currently locked by the administrator." }, 403);
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const now = Date.now();

    // Anti-spam: max 5 requests per 10 mins per IP
    const allowed = await checkAndIncrementRateLimit(env.DB, `req:${ip}`, 5, 10 * 60 * 1000);
    if (!allowed) {
      return jsonResponse({ ok: false, error: "Too many requests. Wait a few minutes or text John." }, 429);
    }

    const body = await request.json().catch(() => ({}));
    const label = String(body.label || "Sound Booth").trim().slice(0, 60) || "Sound Booth";
    const room = String(body.room || "calvary").trim().toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32) || "calvary";

    const reqId = "req_" + randomHex(10);
    const pollSecret = randomHex(24);
    const pollSecretHash = await sha256Hex(pollSecret);
    const pendingExpires = now + 30 * 60 * 1000;

    await env.DB.prepare(`
      INSERT INTO tg_booth_sessions (id, label, room, ip, status, poll_secret_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
    `).bind(reqId, label, room, ip, pollSecretHash, pendingExpires, now).run();

    const approve12hUrl = await buildSignedActionUrl(origin, env, "approve12h", reqId, 3600);
    const approve90dUrl = await buildSignedActionUrl(origin, env, "approve90d", reqId, 3600);
    const denyUrl = await buildSignedActionUrl(origin, env, "deny", reqId, 3600);
    const killUrl = await buildSignedActionUrl(origin, env, "killall", room, 7 * 86400);

    const timeStr = new Date().toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
    const text =
      `🔔 <b>Spoken Light Booth Request</b>\n` +
      `👤 <b>Who:</b> ${escapeHtml(label)}\n` +
      `🏠 <b>Room:</b> <code>${escapeHtml(room)}</code>\n` +
      `🌐 <b>IP:</b> <code>${escapeHtml(ip)}</code> • ${escapeHtml(timeStr)} CT`;

    const tgRes = await sendTelegramMessage(env, text, [
      [
        { text: "✅ Approve (12h)", url: approve12hUrl },
        { text: "♾️ Approve Device", url: approve90dUrl }
      ],
      [
        { text: "🚫 Deny", url: denyUrl },
        { text: "🔒 Lock Site", url: killUrl }
      ]
    ]);

    if (tgRes && tgRes.ok && tgRes.result && tgRes.result.message_id) {
      await env.DB.prepare("UPDATE tg_booth_sessions SET tg_message_id = ? WHERE id = ?")
        .bind(tgRes.result.message_id, reqId).run().catch(() => {});
    }

    return jsonResponse({ ok: true, requestId: reqId, pollSecret });
  }

  // 3. Browser polls every 2s waiting for John's tap on Telegram
  if (url.pathname === "/api/tg-auth/poll" && request.method === "GET") {
    if (await isServiceKilled(env)) {
      return jsonResponse({ ok: true, status: "killed" });
    }
    const reqId = url.searchParams.get("id") || "";
    const pollSecret = url.searchParams.get("secret") || "";
    if (!reqId || !pollSecret) {
      return jsonResponse({ ok: false, error: "Missing parameters" }, 400);
    }

    const row = await env.DB.prepare("SELECT * FROM tg_booth_sessions WHERE id = ?").bind(reqId).first();
    if (!row) return jsonResponse({ ok: false, error: "Request not found" }, 404);

    if (row.poll_secret_hash === "claimed") {
      // Already claimed — check if caller already holds the valid session cookie
      const access = await verifyBoothAccess(request, env);
      if (access && access.sessionId === reqId) {
        return jsonResponse({ ok: true, status: "approved", label: row.label });
      }
      return jsonResponse({ ok: false, status: "claimed", error: "Session already claimed" }, 403);
    }

    const secretHash = await sha256Hex(pollSecret);
    if (!timingSafeEqualStr(secretHash, row.poll_secret_hash)) {
      return jsonResponse({ ok: false, error: "Invalid poll token" }, 403);
    }

    if (row.status === "pending") {
      if (Date.now() > row.expires_at) {
        return jsonResponse({ ok: true, status: "expired" });
      }
      return jsonResponse({ ok: true, status: "pending" });
    }

    if (row.status === "denied" || row.status === "revoked") {
      return jsonResponse({ ok: true, status: row.status });
    }

    if (row.status === "approved") {
      const rawToken = randomHex(32);
      const tokenHash = await sha256Hex(rawToken);
      const maxAgeSec = Math.max(60, Math.floor((row.expires_at - Date.now()) / 1000));

      await env.DB.prepare("UPDATE tg_booth_sessions SET token_hash = ?, poll_secret_hash = 'claimed' WHERE id = ?")
        .bind(tokenHash, reqId).run();

      const cookie = `${TG_COOKIE_NAME}=${rawToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
      return new Response(JSON.stringify({ ok: true, status: "approved", label: row.label }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Set-Cookie": cookie
        }
      });
    }

    return jsonResponse({ ok: true, status: row.status });
  }

  // 4. Emergency Owner Passcode Override (rate-limited: max 5 attempts / 15 min per IP)
  if (url.pathname === "/api/tg-auth/passcode" && request.method === "POST") {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const rlKey = `pass:${ip}`;
    const allowed = await checkAndIncrementRateLimit(env.DB, rlKey, PASSCODE_MAX_ATTEMPTS, PASSCODE_RATE_WINDOW_MS);
    if (!allowed) {
      return jsonResponse({ ok: false, error: "Too many passcode attempts. Try again in 15 minutes." }, 429);
    }

    const body = await request.json().catch(() => ({}));
    const pass = String(body.passcode || "").trim();
    if (!env.ADMIN_BOOTSTRAP_SECRET || !timingSafeEqualStr(pass, env.ADMIN_BOOTSTRAP_SECRET)) {
      return jsonResponse({ ok: false, error: "Invalid owner passcode" }, 401);
    }

    await clearRateLimit(env.DB, rlKey);
    await env.DB.prepare("INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES ('service_killed', '0', CURRENT_TIMESTAMP)").run();

    const reqId = "owner_" + randomHex(10);
    const rawToken = randomHex(32);
    const tokenHash = await sha256Hex(rawToken);
    const maxAgeSec = 90 * 86400;
    const expiresAt = Date.now() + maxAgeSec * 1000;

    await env.DB.prepare(`
      INSERT INTO tg_booth_sessions (id, label, room, ip, status, token_hash, poll_secret_hash, expires_at, created_at)
      VALUES (?, 'Owner Override', 'calvary', ?, 'approved', ?, 'claimed', ?, ?)
    `).bind(reqId, ip, tokenHash, expiresAt, Date.now()).run();

    const revokeUrl = await buildSignedActionUrl(origin, env, "revoke", reqId, 30 * 86400);
    await sendTelegramMessage(
      env,
      `🔑 <b>Owner Passcode Used</b>\nSound Booth unlocked directly from IP <code>${escapeHtml(ip)}</code>.`,
      [[{ text: "🛑 Revoke Session", url: revokeUrl }]]
    ).catch(() => {});

    const cookie = `${TG_COOKIE_NAME}=${rawToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
    return new Response(JSON.stringify({ ok: true, status: "approved" }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Set-Cookie": cookie }
    });
  }

  // 5. Logout / Lock Local Booth
  if (url.pathname === "/api/tg-auth/logout" && request.method === "POST") {
    const cookies = parseCookies(request.headers.get("Cookie") || "");
    if (cookies[TG_COOKIE_NAME]) {
      const th = await sha256Hex(cookies[TG_COOKIE_NAME]);
      await env.DB.prepare("UPDATE tg_booth_sessions SET status = 'revoked' WHERE token_hash = ?").bind(th).run().catch(() => {});
    }
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.append("Set-Cookie", `${TG_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    headers.append("Set-Cookie", `sl_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }

  // 6. Signed 1-Tap Telegram Action Links
  if (url.pathname === "/api/tg-act" && request.method === "GET") {
    const ua = request.headers.get("User-Agent") || "";
    if (BOT_UA_PATTERN.test(ua)) {
      return htmlActionCard("Spoken Light", "Open this link in your browser to execute the control action.", "#3b82f6");
    }

    const act = url.searchParams.get("act") || "";
    const id = url.searchParams.get("id") || "";
    const exp = parseInt(url.searchParams.get("exp") || "0", 10);
    const sig = url.searchParams.get("sig") || "";

    if (!act || !id || !exp || !sig || Math.floor(Date.now() / 1000) > exp) {
      return htmlActionCard("Link Expired", "This Telegram action button has expired.", "#ef4444");
    }
    const expectedSig = await hmacHex(env, `${act}|${id}|${exp}`);
    if (!timingSafeEqualStr(sig, expectedSig)) {
      return htmlActionCard("Invalid Signature", "Action verification failed.", "#ef4444");
    }

    if (act === "approve12h" || act === "approve90d" || act === "approve") {
      const row = await env.DB.prepare("SELECT * FROM tg_booth_sessions WHERE id = ?").bind(id).first();
      if (!row) return htmlActionCard("Not Found", "Request no longer exists.", "#f59e0b");
      if (row.status !== "pending") {
        return htmlActionCard("Already Handled", `This request is already marked as <b>${escapeHtml(row.status)}</b>.`, "#f59e0b");
      }

      const ttlMs = act === "approve90d" ? 90 * 86400 * 1000 : 12 * 3600 * 1000;
      const labelDur = act === "approve90d" ? "90 Days (Trusted Device)" : "12 Hours";
      await env.DB.prepare("UPDATE tg_booth_sessions SET status = 'approved', expires_at = ? WHERE id = ?")
        .bind(Date.now() + ttlMs, id).run();
      await env.DB.prepare("INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES ('service_killed', '0', CURRENT_TIMESTAMP)").run();

      const revokeUrl = await buildSignedActionUrl(origin, env, "revoke", id, 30 * 86400);
      const killUrl = await buildSignedActionUrl(origin, env, "killall", row.room || "calvary", 30 * 86400);
      await editTelegramMessage(
        env,
        row.tg_message_id,
        `✅ <b>APPROVED (${labelDur})</b>\n👤 <b>Who:</b> ${escapeHtml(row.label)}\n🏠 <b>Room:</b> <code>${escapeHtml(row.room)}</code>`,
        [[
          { text: "🛑 Revoke Booth", url: revokeUrl },
          { text: "🔒 Kill Entire Site", url: killUrl }
        ]]
      );
      return htmlActionCard("✅ Booth Approved", `${escapeHtml(row.label)} (${labelDur}) is now unlocked automatically.`, "#10b981");
    }

    if (act === "deny") {
      const row = await env.DB.prepare("SELECT * FROM tg_booth_sessions WHERE id = ?").bind(id).first();
      await env.DB.prepare("UPDATE tg_booth_sessions SET status = 'denied' WHERE id = ?").bind(id).run();
      if (row && row.tg_message_id) {
        await editTelegramMessage(
          env,
          row.tg_message_id,
          `🚫 <b>DENIED</b>\n👤 <b>Who:</b> ${escapeHtml(row.label)} (<code>${escapeHtml(row.ip)}</code>)`
        );
      }
      return htmlActionCard("🚫 Request Denied", "Sound Booth access request was rejected.", "#f59e0b");
    }

    if (act === "revoke") {
      const row = await env.DB.prepare("SELECT * FROM tg_booth_sessions WHERE id = ?").bind(id).first();
      await env.DB.prepare("UPDATE tg_booth_sessions SET status = 'revoked' WHERE id = ?").bind(id).run();
      if (row && row.room) await forceStopRoom(env, row.room);
      if (row && row.tg_message_id) {
        await editTelegramMessage(
          env,
          row.tg_message_id,
          `🛑 <b>REVOKED &amp; STOPPED</b>\n👤 <b>Booth:</b> ${escapeHtml(row.label)}`
        );
      }
      return htmlActionCard("🛑 Booth Revoked", "Session revoked and live stream halted immediately.", "#ef4444");
    }

    if (act === "killall") {
      await env.DB.prepare("INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES ('service_killed', '1', CURRENT_TIMESTAMP)").run();
      await env.DB.prepare("UPDATE tg_booth_sessions SET status = 'revoked' WHERE status IN ('approved', 'pending')").run();
      await Promise.all([
        forceStopRoom(env, id),
        forceStopRoom(env, "calvary"),
        forceStopRoom(env, "main"),
        forceStopRoom(env, "demo")
      ]);
      const enableUrl = await buildSignedActionUrl(origin, env, "enable", "global", 30 * 86400);
      await sendTelegramMessage(
        env,
        `🔒 <b>SPOKEN LIGHT KILLED</b>\nAll active streams stopped, overlays cleared, and AI transcription hard-locked.`,
        [[{ text: "🔓 Re-Enable Spoken Light", url: enableUrl }]]
      );
      return htmlActionCard("🔒 Spoken Light Killed", "All streams stopped and AI billing locked down. Tap Re-Enable in Telegram anytime.", "#ef4444");
    }

    if (act === "enable") {
      await env.DB.prepare("INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES ('service_killed', '0', CURRENT_TIMESTAMP)").run();
      const killUrl = await buildSignedActionUrl(origin, env, "killall", "calvary", 30 * 86400);
      await sendTelegramMessage(
        env,
        `🟢 <b>SPOKEN LIGHT RE-ENABLED</b>\nService is back online and accepting Telegram approval requests.`,
        [[{ text: "🔒 Kill Entire Service", url: killUrl }]]
      );
      return htmlActionCard("🟢 Spoken Light Enabled", "Service is back online and ready.", "#10b981");
    }
  }

  return null;
}
