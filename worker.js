const HEADERS_TO_CLEAR = new Set([
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-max-age",
  "access-control-allow-credentials",
  "access-control-expose-headers",
  "access-control-request-method",
  "access-control-request-headers",
  "origin",
  "vary",
  "referer",
  "server",
  "x-cache",
  "via",
  "x-amz-cf-pop",
  "x-amz-cf-id",
  "content-encoding",
  "content-length",
  "transfer-encoding",
]);

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  };
}

function proxyUrl(url, headers, ext, origin) {
  const encoded = btoa(JSON.stringify({ url, headers: headers || {}, ext }));
  const proxy = new URL("/api/proxy/", origin);
  proxy.searchParams.set("source", encoded);
  return `${proxy.pathname}${proxy.search}`;
}

function rewriteKeyLine(line, headers, origin) {
  const match = line.match(/https?:\/\/[^"\s]+/);
  if (!match) return line;
  return line.replace(match[0], proxyUrl(match[0], headers, ".ts", origin));
}

function responseHeaders(upstreamHeaders, env, isPlaylist = false) {
  const headers = new Headers();
  for (const [name, value] of upstreamHeaders) {
    if (!HEADERS_TO_CLEAR.has(name.toLowerCase())) {
      headers.set(name, value);
    }
  }

  for (const [name, value] of Object.entries(corsHeaders(env))) {
    headers.set(name, value);
  }

  if (isPlaylist) {
    headers.set("Content-Type", "application/vnd.apple.mpegurl");
  }
  return headers;
}

async function handleProxy(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(env) });
  }

  const requestUrl = new URL(request.url);
  const rawSource = requestUrl.searchParams.get("source");
  if (!rawSource) {
    return new Response("Missing source parameter", { status: 400 });
  }

  let source;
  try {
    source = JSON.parse(atob(rawSource));
    const parsedUrl = new URL(source?.url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error("Unsupported protocol");
    }
  } catch {
    return new Response("Invalid source parameter", { status: 400 });
  }

  const ext = typeof source.ext === "string" ? source.ext : "";
  const fetchHeaders =
    source.headers && typeof source.headers === "object" && !Array.isArray(source.headers)
      ? source.headers
      : {};
  const timeoutMs = Number(env.REQUEST_TIMEOUT_MS) || 30000;

  let upstream;
  try {
    upstream = await fetch(source.url, {
      headers: fetchHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return new Response("Request error", {
      status: 502,
      headers: corsHeaders(env),
    });
  }

  if (request.method === "HEAD") {
    return new Response(null, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders(upstream.headers, env, ext.startsWith(".m3u")),
    });
  }

  if (ext.startsWith(".m3u")) {
    try {
      const text = await upstream.text();
      const isMaster = text.includes("RESOLUTION=");
      const lines = text.split(/\r?\n/);
      const rewritten = lines.map((line) => {
        if (line.startsWith("#")) {
          return line.startsWith("#EXT-X-KEY:")
            ? rewriteKeyLine(line, fetchHeaders, requestUrl.origin)
            : line;
        }
        if (isMaster && line.trim()) {
          const uri = new URL(line.trim(), source.url);
          return proxyUrl(uri.href, fetchHeaders, ".m3u8", requestUrl.origin);
        }
        if (!isMaster && /\w+/.test(line)) {
          const uri = new URL(line.trim(), source.url);
          return proxyUrl(uri.href, fetchHeaders, ".ts", requestUrl.origin);
        }
        return line;
      });

      return new Response(rewritten.join("\n"), {
        status: upstream.status,
        headers: responseHeaders(upstream.headers, env, true),
      });
    } catch {
      return new Response("Playlist request error", {
        status: 502,
        headers: corsHeaders(env),
      });
    }
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders(upstream.headers, env),
  });
}

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname !== "/api/proxy" && pathname !== "/api/proxy/") {
      return new Response("Not found", { status: 404 });
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      return new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD, OPTIONS" },
      });
    }
    return handleProxy(request, env);
  },
};
