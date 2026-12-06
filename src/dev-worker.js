// spoken-light-dev Worker: Read-Only Preview Isolation Guard
// Serves the .NET 10 Blazor WASM wizard and proxies ONLY read-only viewer/status endpoints
// to production `spoken_light`. Blocks all mutating API writes, Telegram approval requests,
// and booth broadcast mutations so dev testing can never alter live church state.

const READ_ONLY_PROXY_PATHS = new Set([
  "/live",
  "/live.html",
  "/listen",
  "/overlay",
  "/overlay.html",
  "/stats",
  "/stats.html",
  "/sermons",
  "/sermons.html",
  "/about",
  "/about.html"
]);

const READ_ONLY_API_PATHS = new Set([
  "/api/tenants",
  "/api/stats",
  "/api/tg-auth/status",
  "/api/usage"
]);

const BLOCKED_MUTATION_PATHS = new Set([
  "/booth",
  "/booth.html"
]);

function readOnlyBlockedResponse(pathname, method) {
  return new Response(
    JSON.stringify({
      ok: false,
      error: "spokenlight-dev is a read-only preview environment. Use https://spokenlight.dondlingergc.com for live booth, approval, or broadcast actions.",
      blocked_path: pathname,
      method
    }),
    {
      status: 403,
      headers: {
        "Content-Type": "application/json",
        "X-SpokenLight-Env": "dev-readonly"
      }
    }
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const isReadOnlyMethod = method === "GET" || method === "HEAD";
    const isWsUpgrade = (request.headers.get("Upgrade") || "").toLowerCase() === "websocket";

    // Block booth routes and all non-GET API calls from mutating prod state
    if (BLOCKED_MUTATION_PATHS.has(url.pathname)) {
      return readOnlyBlockedResponse(url.pathname, method);
    }

    if (url.pathname.startsWith("/api/")) {
      if (!isReadOnlyMethod || !READ_ONLY_API_PATHS.has(url.pathname)) {
        return readOnlyBlockedResponse(url.pathname, method);
      }
      const targetUrl = new URL(url.toString());
      targetUrl.hostname = "spokenlight.dondlingergc.com";
      return env.SPOKEN_LIGHT_API.fetch(new Request(targetUrl.toString(), request));
    }

    // Allow read-only viewer WebSockets ONLY on /ws/listen or /live viewer streams (block booth/ingest WS)
    if (isWsUpgrade) {
      const isViewerWs = url.pathname.startsWith("/ws/listen") || url.pathname === "/ws";
      if (!isViewerWs || url.searchParams.get("role") === "booth" || url.searchParams.get("role") === "speaker") {
        return readOnlyBlockedResponse(url.pathname, "WEBSOCKET");
      }
      const targetUrl = new URL(url.toString());
      targetUrl.hostname = "spokenlight.dondlingergc.com";
      return env.SPOKEN_LIGHT_API.fetch(new Request(targetUrl.toString(), request));
    }

    if (READ_ONLY_PROXY_PATHS.has(url.pathname) && isReadOnlyMethod) {
      const targetUrl = new URL(url.toString());
      targetUrl.hostname = "spokenlight.dondlingergc.com";
      return env.SPOKEN_LIGHT_API.fetch(new Request(targetUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
  }
};
