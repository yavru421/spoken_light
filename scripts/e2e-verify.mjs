#!/usr/bin/env node
/**
 * Spoken Light Live E2E Latency, Lexicon & Idle-Closure Verification Harness
 * Usage:
 *   SL_PASSCODE=<owner_passcode> node scripts/e2e-verify.mjs [--room calvary-church-e2e] [--audio audio/2026-09-20_Sermon_Preaching_28m-59m.mp3]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ORIGIN = process.env.SL_ORIGIN || "https://spokenlight.dondlingergc.com";
const WS_ORIGIN = ORIGIN.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const ROOM = getArg("--room", "calvary-church-e2e");
const AUDIO_PATH = getArg("--audio", "audio/2026-09-20_Sermon_Preaching_28m-59m.mp3");
const OFFSET_SEC = getArg("--offset", "120");
const DURATION_SEC = Number(getArg("--duration", "10"));
const PASSCODE = (process.env.SL_PASSCODE || (!process.stdin.isTTY ? fs.readFileSync(0, "utf8") : "")).trim();

if (!PASSCODE) {
  console.error("ERROR: Set SL_PASSCODE or pipe passcode via stdin before running e2e-verify.mjs");
  process.exit(1);
}

function extractPcm16k(audioFile, offsetSec, durationSec) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const ff = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-ss", String(offsetSec),
      "-t", String(durationSec),
      "-i", audioFile,
      "-ac", "1",
      "-ar", "16000",
      "-f", "s16le",
      "pipe:1"
    ]);
    ff.stdout.on("data", (d) => chunks.push(d));
    let errText = "";
    ff.stderr.on("data", (d) => { errText += d.toString(); });
    ff.on("error", reject);
    ff.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg exited ${code}: ${errText}`));
      resolve(Buffer.concat(chunks));
    });
  });
}

function pcmToWav(pcmBuf, sampleRate = 16000) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuf.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBuf.length, 40);
  return Buffer.concat([header, pcmBuf]);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  const report = {
    origin: ORIGIN,
    room: ROOM,
    authGate401: false,
    lexiconWriteGate401: false,
    usageAllGate401: false,
    loginOk: false,
    lexiconIsolation: null,
    privacyGate403: false,
    nova3: null,
    whisper: null,
    pauseClosure: null,
    usageMetering: null,
    es419Benchmark: null,
    logoutOk: false
  };

  // 1. Verify unauthenticated write & cross-room gates return 401
  const [unauthTrans, unauthLex, unauthUsageAll] = await Promise.all([
    fetch(`${ORIGIN}/api/transcribe?room=${encodeURIComponent(ROOM)}`, { method: "POST" }),
    fetch(`${ORIGIN}/api/lexicon?room=${encodeURIComponent(ROOM)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ terms: "unauthorized" })
    }),
    fetch(`${ORIGIN}/api/usage?room=all`)
  ]);
  report.authGate401 = unauthTrans.status === 401;
  report.lexiconWriteGate401 = unauthLex.status === 401;
  report.usageAllGate401 = unauthUsageAll.status === 401;
  if (!report.authGate401 || !report.lexiconWriteGate401 || !report.usageAllGate401) {
    throw new Error(`Auth gate mismatch: transcribe=${unauthTrans.status}, lexicon=${unauthLex.status}, usageAll=${unauthUsageAll.status}`);
  }

  // 2. Authenticate via owner passcode
  const loginRes = await fetch(`${ORIGIN}/api/tg-auth/passcode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: PASSCODE })
  });
  const setCookie = loginRes.headers.get("set-cookie") || "";
  const cookieMatch = setCookie.match(/sl_tg_session=[^;]+/);
  if (!loginRes.ok || !cookieMatch) {
    const body = await loginRes.text().catch(() => "");
    throw new Error(`Passcode login failed (${loginRes.status}): ${body}`);
  }
  const cookieHeader = cookieMatch[0];
  report.loginOk = true;

  try {
    // 2b. Verify per-room lexicon isolation, persistence, and privacy default gate
    const calvaryLex = await fetch(`${ORIGIN}/api/lexicon?room=calvary&refresh=1`).then((r) => r.json());
    const testRoomBefore = await fetch(`${ORIGIN}/api/lexicon?room=${encodeURIComponent(ROOM)}&refresh=1`).then((r) => r.json());
    const saveLexRes = await fetch(`${ORIGIN}/api/lexicon?room=${encodeURIComponent(ROOM)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({
        preset: "church",
        terms: "Pastor Zach, Pastor Jay, Calvary Baptist Church, prosopolempsia, James 2",
        includeBasePack: true,
        archiveOptIn: false
      })
    }).then((r) => r.json());
    const archiveBlockedRes = await fetch(`${ORIGIN}/api/archive/start?room=${encodeURIComponent(ROOM)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ title: "Privacy Gate Test" })
    });
    report.privacyGate403 = archiveBlockedRes.status === 403;
    report.lexiconIsolation = {
      calvaryTermCount: calvaryLex.termCount,
      calvaryCleanNoHardwareLeak: !/(soffit|fascia|romex|duckdb|wasapi|menards)/i.test(calvaryLex.terms || ""),
      testRoomInitialTerms: testRoomBefore.termCount,
      testRoomSavedOk: Boolean(saveLexRes.ok),
      testRoomSavedCount: saveLexRes.termCount,
      testRoomActiveKeyterms: saveLexRes.activeKeytermCount
    };

    // Prepare 16kHz PCM from real Calvary Baptist sermon recording
    const resolvedAudio = path.resolve(AUDIO_PATH);
    if (!fs.existsSync(resolvedAudio)) {
      throw new Error(`Audio sample not found: ${resolvedAudio}`);
    }
    const pcmBuf = await extractPcm16k(resolvedAudio, OFFSET_SEC, DURATION_SEC);
    const audioDurationSec = +(pcmBuf.length / (16000 * 2)).toFixed(2);

    // Ensure test room is in sermon mode
    const boothWs = new WebSocket(`${WS_ORIGIN}/api/ws?room=${encodeURIComponent(ROOM)}&role=booth`, {
      headers: { Cookie: cookieHeader }
    });
    const viewerWs = new WebSocket(`${WS_ORIGIN}/api/ws?room=${encodeURIComponent(ROOM)}&role=viewer&lang=es`);

    const interims = [];
    const finals = [];
    let firstAudioSentAt = 0;
    let firstInterimMs = null;
    let firstFinalMs = null;

    await Promise.all([
      new Promise((res, rej) => { boothWs.onopen = res; boothWs.onerror = rej; }),
      new Promise((res, rej) => { viewerWs.onopen = res; viewerWs.onerror = rej; })
    ]);

    boothWs.send(JSON.stringify({ type: "set_mode", mode: "sermon" }));
    boothWs.send(JSON.stringify({ type: "set_language", language: "es" }));
    await sleep(150);

    viewerWs.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        const now = Date.now();
        if (msg.type === "caption_interim") {
          if (firstAudioSentAt && firstInterimMs === null) firstInterimMs = now - firstAudioSentAt;
          interims.push({ elapsedMs: firstAudioSentAt ? now - firstAudioSentAt : 0, text: msg.text, sourceText: msg.sourceText });
        } else if (msg.type === "caption") {
          if (firstAudioSentAt && firstFinalMs === null) firstFinalMs = now - firstAudioSentAt;
          finals.push({ elapsedMs: firstAudioSentAt ? now - firstAudioSentAt : 0, text: msg.text, sourceText: msg.sourceText });
        }
      } catch (_) {}
    };

    // 3. Test Real-Time Nova-3 WebSocket Streaming + D1 Keyterm Boosting
    const streamWs = new WebSocket(
      `${WS_ORIGIN}/api/stream?room=${encodeURIComponent(ROOM)}&lang=es&preset=church`,
      { headers: { Cookie: cookieHeader } }
    );

    let streamReady = null;
    const streamMetrics = [];
    let streamClosedReason = null;

    const readyPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Timed out waiting for stream_ready")), 10000);
      streamWs.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "stream_ready") {
            streamReady = msg;
            clearTimeout(t);
            resolve(msg);
          } else if (msg.type === "stream_metrics") {
            streamMetrics.push(msg);
          } else if (msg.type === "stream_standby" || msg.type === "stream_closed") {
            streamClosedReason = msg.reason || msg.type;
          } else if (msg.type === "stream_error") {
            clearTimeout(t);
            reject(new Error(`stream_error: ${msg.error}`));
          }
        } catch (_) {}
      };
      streamWs.onerror = (e) => { clearTimeout(t); reject(new Error(`streamWs error: ${e.message || e}`)); };
    });

    await readyPromise;

    // Stream 100ms chunks (3200 bytes) in real time
    const FRAME_BYTES = 3200;
    firstAudioSentAt = Date.now();
    for (let off = 0; off < pcmBuf.length; off += FRAME_BYTES) {
      if (streamWs.readyState !== WebSocket.OPEN) break;
      streamWs.send(pcmBuf.subarray(off, Math.min(off + FRAME_BYTES, pcmBuf.length)));
      await sleep(100);
    }
    // Wait 1.8s for final endpointing + translation
    await sleep(1800);

    const midStats = await fetch(`${ORIGIN}/api/stats?room=${encodeURIComponent(ROOM)}`).then((r) => r.json());

    report.nova3 = {
      audioFile: AUDIO_PATH,
      audioDurationSec,
      profile: streamReady?.profile,
      keytermCount: streamReady?.keytermCount,
      keytermMode: streamReady?.keytermMode,
      contextPreset: streamReady?.contextPreset,
      d1ContextLoaded: streamReady?.d1ContextLoaded,
      firstInterimMs,
      firstFinalMs,
      interimCount: interims.length,
      finalCount: finals.length,
      avgTranslateMs: streamMetrics.length
        ? Math.round(streamMetrics.reduce((a, b) => a + (b.translateMs || 0), 0) / streamMetrics.length)
        : null,
      sampleInterims: interims.slice(0, 4),
      finals,
      liveStats: {
        sttEngine: midStats.sttEngine,
        activeAudioStreams: midStats.activeAudioStreams,
        lastStreamError: midStats.lastStreamError
      }
    };

    // 4. Test Pause Socket Closure (worship mode must immediately close active Nova-3 stream -> 0 streams)
    const closedPromise = new Promise((resolve) => {
      const t = setTimeout(() => resolve({ closed: false }), 4000);
      streamWs.onclose = (ev) => {
        clearTimeout(t);
        resolve({ closed: true, code: ev.code, reason: ev.reason || streamClosedReason });
      };
    });
    const tPause0 = Date.now();
    boothWs.send(JSON.stringify({ type: "set_mode", mode: "worship" }));
    const closeInfo = await closedPromise;
    const pauseCloseMs = Date.now() - tPause0;
    await sleep(200);
    const pausedStats = await fetch(`${ORIGIN}/api/stats?room=${encodeURIComponent(ROOM)}`).then((r) => r.json());

    // Attempt to open /api/stream while paused — must immediately return stream_standby & close
    const blockedWhilePaused = await new Promise((resolve) => {
      const ws2 = new WebSocket(`${WS_ORIGIN}/api/stream?room=${encodeURIComponent(ROOM)}&lang=es`, {
        headers: { Cookie: cookieHeader }
      });
      let gotStandby = null;
      const t = setTimeout(() => resolve({ gotStandby, closed: false }), 4000);
      ws2.onmessage = (ev) => {
        try {
          const m = JSON.parse(ev.data);
          if (m.type === "stream_standby") gotStandby = m.reason;
        } catch (_) {}
      };
      ws2.onclose = () => {
        clearTimeout(t);
        resolve({ gotStandby, closed: true });
      };
    });

    report.pauseClosure = {
      closedImmediately: closeInfo.closed,
      pauseCloseMs,
      closeReason: closeInfo.reason,
      activeAudioStreamsAfterPause: pausedStats.activeAudioStreams,
      sttEngineAfterPause: pausedStats.sttEngine,
      blockedReopenWhilePaused: blockedWhilePaused
    };

    // Restore sermon mode before testing Whisper Turbo Eco endpoint
    boothWs.send(JSON.stringify({ type: "set_mode", mode: "sermon" }));
    await sleep(200);

    // 5. Test Whisper Turbo Eco (/api/transcribe) with live D1 lexicon initial_prompt
    const wavBuf = pcmToWav(pcmBuf.subarray(0, Math.min(pcmBuf.length, 16000 * 2 * 6)));
    const tW0 = Date.now();
    const wRes = await fetch(`${ORIGIN}/api/transcribe?room=${encodeURIComponent(ROOM)}&lang=es`, {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        "Cookie": cookieHeader,
        "X-Target-Language": "es",
        "X-Context-Preset": "church"
      },
      body: wavBuf
    });
    const wJson = await wRes.json();
    report.whisper = {
      httpStatus: wRes.status,
      totalMs: Date.now() - tW0,
      whisperModel: wJson.whisperModel,
      whisperMs: wJson.whisperMs,
      translateMs: wJson.translateMs,
      contextPreset: wJson.contextPreset,
      lexiconTermsUsed: wJson.lexiconTermsUsed,
      sourceText: wJson.sourceText,
      text: wJson.text
    };

    // 5b. Wait briefly for non-blocking waitUntil D1 metering writes, then verify /api/usage
    await sleep(1500);
    const [usageRoom, usageAll] = await Promise.all([
      fetch(`${ORIGIN}/api/usage?room=${encodeURIComponent(ROOM)}&days=1`).then((r) => r.json()),
      fetch(`${ORIGIN}/api/usage?room=all&days=1`, { headers: { Cookie: cookieHeader } }).then((r) => r.json())
    ]);
    report.usageMetering = {
      roomOk: Boolean(usageRoom.ok),
      allRoomsAuthOk: Boolean(usageAll.ok),
      summary: usageRoom.summary,
      byEngine: usageRoom.byEngine,
      privacy: usageRoom.privacy,
      recentCount: (usageRoom.recentSessions || []).length
    };

    // 5c. Empirical EN -> ES Benchmark & Adversarial False-Positive Stress Suite
    const benchSamples = [
      {
        label: "sermon_live_fragment",
        prevSourceText: "Recognized by what a person knows",
        text: "But James is going to tell us that you can",
        expectSantiago: true
      },
      {
        label: "sermon_live_james",
        prevSourceText: "Recognized by what a person knows.",
        text: "But James is going to tell us that you can recognize true faith by how you treat one another.",
        expectSantiago: true
      },
      {
        label: "rv60_books",
        prevSourceText: "",
        text: "Open your Bibles to James 2:1, Acts 4:12, and Revelation 21:4.",
        expectSantiago: true,
        expectHechos: true,
        expectApocalipsis: true
      },
      {
        label: "theology_fellowship_covenant",
        prevSourceText: "",
        text: "True Christian fellowship rests on the new covenant and the righteousness of Christ."
      },
      {
        label: "es419_neutral_register",
        prevSourceText: "",
        text: "Grab your Bible today, brothers and sisters, and look at 1 Corinthians 13:4."
      },
      {
        label: "fp_personal_james_and_stems",
        prevSourceText: "",
        text: "My brother-in-law James helped us gather the chairs and choose a good spot.",
        forbidSantiago: true,
        forbidMangledStems: true
      },
      {
        label: "fp_acts_of_kindness",
        prevSourceText: "",
        text: "Small acts of kindness show the love of Christ every day.",
        forbidHechos: true
      }
    ];
    const comparisons = [];
    for (const sample of benchSamples) {
      const callMt = async (mode, model = "") => {
        const t0 = Date.now();
        const r = await fetch(`${ORIGIN}/api/translate?room=${encodeURIComponent(ROOM)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookieHeader },
          body: JSON.stringify({
            text: sample.text,
            sourceLanguage: "en",
            language: "es",
            preset: "church",
            mode,
            model,
            prevSourceText: sample.prevSourceText
          })
        }).then((res) => res.json());
        return {
          text: r.text,
          engine: r.engine,
          fallbackUsed: Boolean(r.fallbackUsed),
          errorNote: r.errorNote || null,
          serverLatencyMs: r.latencyMs,
          roundTripMs: Date.now() - t0
        };
      };
      const prodFinal = await callMt("final");
      const optInLlm = args.includes("--bench-models") ? await callMt("llm") : null;
      const txt = prodFinal.text || "";
      comparisons.push({
        label: sample.label,
        source: sample.text,
        prodFinal,
        ...(optInLlm ? { optInLlm } : {}),
        checks: {
          singleCallNoFallback: !prodFinal.fallbackUsed && prodFinal.engine === "@cf/meta/m2m100-1.2b",
          rv60SantiagoOk: sample.expectSantiago ? /\bSantiago\b/.test(txt) : (sample.forbidSantiago ? !/\bSantiago\b/.test(txt) : true),
          rv60HechosOk: sample.expectHechos ? /\bHechos\b/.test(txt) : (sample.forbidHechos ? !/\bHechos\b/.test(txt) : true),
          rv60ApocalipsisOk: sample.expectApocalipsis ? /\bApocalipsis\b/.test(txt) : true,
          noMangledStems: !/\b(retomar|estomar|atomar|entomar)\b/i.test(txt),
          noBeca: !/\bbeca(s)?\b/i.test(txt),
          noVosotros: !/\b(vosotr[oa]s|vuestr[oa]s?|tomad|mirad|abrid)\b/i.test(txt),
          noCoger: !/\bco(g(er|e|es|emos|en|i[oó]|iste|imos|ieron|iendo|ido)|j(o|a|as|amos|an))\b/i.test(txt)
        }
      });
    }
    report.es419Benchmark = {
      prodFinalAvgServerMs: Math.round(comparisons.reduce((a, c) => a + (c.prodFinal.serverLatencyMs || 0), 0) / comparisons.length),
      prodFinalMaxServerMs: Math.max(...comparisons.map((c) => c.prodFinal.serverLatencyMs || 0)),
      allChecksPassed: comparisons.every((c) => Object.values(c.checks).every(Boolean)),
      comparisons
    };

    try { boothWs.close(); } catch (_) {}
    try { viewerWs.close(); } catch (_) {}
  } finally {
    // 6. Revoke temporary owner session cleanly
    const logoutRes = await fetch(`${ORIGIN}/api/tg-auth/logout`, {
      method: "POST",
      headers: { Cookie: cookieHeader }
    }).catch(() => null);
    report.logoutOk = Boolean(logoutRes && logoutRes.ok);
  }

  console.log(JSON.stringify(report, null, 2));
}

run().catch((err) => {
  console.error("E2E_FAILED:", err?.stack || err);
  process.exit(1);
});
