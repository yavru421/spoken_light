window.wizardInterop = (() => {
    let audioCtx = null;
    let mediaStream = null;
    let analyser = null;
    let rafId = null;

    async function enumerateAudioInputs() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
            return [];
        }
        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            return devices
                .filter((d) => d.kind === "audioinput")
                .map((d, idx) => ({
                    deviceId: d.deviceId || "",
                    label: d.label || `Audio Input ${idx + 1}`
                }));
        } catch {
            return [];
        }
    }

    async function startVuProbe(deviceId, dotNetHelper) {
        await stopVuProbe();
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            return "Browser audio capture is unavailable in this context.";
        }
        try {
            const audioConstraints = deviceId
                ? { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
                : { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

            mediaStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
            const Ctx = window.AudioContext || window.webkitAudioContext;
            audioCtx = new Ctx();
            if (audioCtx.state === "suspended") {
                await audioCtx.resume();
            }

            const source = audioCtx.createMediaStreamSource(mediaStream);
            analyser = audioCtx.createAnalyser();
            analyser.fftSize = 1024;
            source.connect(analyser);

            const samples = new Float32Array(analyser.fftSize);
            let lastEmit = 0;

            const tick = (now) => {
                if (!analyser) return;
                analyser.getFloatTimeDomainData(samples);
                let sumSq = 0;
                let peak = 0;
                for (let i = 0; i < samples.length; i++) {
                    const v = samples[i];
                    sumSq += v * v;
                    const av = Math.abs(v);
                    if (av > peak) peak = av;
                }
                const rms = Math.sqrt(sumSq / samples.length);
                if (now - lastEmit >= 75) {
                    lastEmit = now;
                    dotNetHelper.invokeMethodAsync("OnAudioSample", rms, peak).catch(() => {});
                }
                rafId = requestAnimationFrame(tick);
            };
            rafId = requestAnimationFrame(tick);
            return null;
        } catch (err) {
            await stopVuProbe();
            return err && err.message ? err.message : "Microphone permission denied or device unavailable.";
        }
    }

    async function stopVuProbe() {
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        analyser = null;
        if (mediaStream) {
            for (const track of mediaStream.getTracks()) {
                try { track.stop(); } catch {}
            }
            mediaStream = null;
        }
        if (audioCtx) {
            try { await audioCtx.close(); } catch {}
            audioCtx = null;
        }
    }

    function probeWebSocket(wsUrl) {
        return new Promise((resolve) => {
            const t0 = performance.now();
            let settled = false;
            let ws = null;

            const finish = (payload) => {
                if (settled) return;
                settled = true;
                try { if (ws && ws.readyState < 2) ws.close(); } catch {}
                resolve(payload);
            };

            const timer = setTimeout(() => {
                finish({ ok: false, latencyMs: Math.round(performance.now() - t0), error: "Timed out after 5000ms" });
            }, 5000);

            try {
                ws = new WebSocket(wsUrl);
                ws.onmessage = (evt) => {
                    clearTimeout(timer);
                    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
                    try {
                        const msg = JSON.parse(evt.data);
                        finish({
                            ok: true,
                            latencyMs,
                            tenantId: msg.tenantId || "",
                            mode: msg.mode || "",
                            sttEngine: msg.sttEngine || "",
                            targetLanguage: msg.targetLanguage || ""
                        });
                    } catch {
                        finish({ ok: true, latencyMs });
                    }
                };
                ws.onerror = () => {
                    clearTimeout(timer);
                    finish({ ok: false, latencyMs: Math.round(performance.now() - t0), error: "WebSocket connection failed" });
                };
                ws.onclose = (evt) => {
                    if (!settled) {
                        clearTimeout(timer);
                        finish({ ok: false, latencyMs: Math.round(performance.now() - t0), error: `Closed (${evt.code})` });
                    }
                };
            } catch (err) {
                clearTimeout(timer);
                finish({ ok: false, latencyMs: Math.round(performance.now() - t0), error: err.message || "WebSocket error" });
            }
        });
    }

    async function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
        }
    }

    function printPage() {
        window.print();
    }

    return {
        enumerateAudioInputs,
        startVuProbe,
        stopVuProbe,
        probeWebSocket,
        copyText,
        printPage
    };
})();
