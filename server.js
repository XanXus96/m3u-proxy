import http from "node:http";
import {
  createApp,
  createRouter,
  defineEventHandler,
  getQuery,
  send,
  sendStream,
  setHeader,
  setHeaders,
  setResponseStatus,
  toNodeListener,
} from "h3";
import needle from "needle";

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS) || 30000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";

const HEADERS_TO_CLEAR = [
  "Access-Control-Allow-Origin",
  "Access-Control-Allow-Methods",
  "Access-Control-Allow-Headers",
  "Access-Control-Max-Age",
  "Access-Control-Allow-Credentials",
  "Access-Control-Expose-Headers",
  "Access-Control-Request-Method",
  "Access-Control-Request-Headers",
  "Origin",
  "Vary",
  "Referer",
  "Server",
  "x-cache",
  "via",
  "x-amz-cf-pop",
  "x-amz-cf-id",
];

const formattedResponse = (event, data) => {
  for (const header of HEADERS_TO_CLEAR) {
    setHeader(event, header, "");
  }

  setHeader(event, "Content-Type", "application/vnd.apple.mpegurl");
  setHeader(event, "Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  setHeader(event, "Access-Control-Allow-Headers", "*");
  setHeader(event, "Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");

  return send(event, data);
};

const proxyUrl = (url, headers, ext) =>
  `/api/proxy/?source=${encodeURIComponent(
    btoa(
      JSON.stringify({
        url,
        headers: headers || {},
        ext,
      })
    )
  )}`;

const rewriteKeyLine = (line, headers) => {
  const match = line.match(/https?:\/\/[^"\s]+/);
  if (!match) return line;
  return line.replace(match[0], proxyUrl(match[0], headers, ".ts"));
};

const filterHeaders = (headers = {}) => {
  const clean = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      value !== undefined &&
      !["content-encoding", "content-length", "transfer-encoding"].includes(lower)
    ) {
      clean[key] = value;
    }
  }
  return clean;
};

const proxyHandler = defineEventHandler(async (event) => {
  if (event.method === "OPTIONS") {
    setHeader(event, "Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    setHeader(event, "Access-Control-Allow-Headers", "*");
    setHeader(event, "Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    setHeader(event, "Access-Control-Max-Age", "86400");
    setResponseStatus(event, 204);
    return send(event, "");
  }

  const query = getQuery(event);
  const rawSource = typeof query.source === "string" ? query.source : "";

  if (!rawSource) {
    setResponseStatus(event, 400);
    return send(event, "Missing source parameter");
  }

  let source;
  try {
    source = JSON.parse(atob(rawSource));
    const parsed = new URL(source?.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Unsupported protocol");
    }
  } catch {
    setResponseStatus(event, 400);
    return send(event, "Invalid source parameter");
  }

  const ext = typeof source.ext === "string" ? source.ext : "";
  const fetchHeaders =
    source.headers && typeof source.headers === "object" ? source.headers : {};

  if (ext.startsWith(".m3u")) {
    try {
      const response = await needle("get", source.url, {
        headers: fetchHeaders,
        follow_max: 5,
        response_timeout: REQUEST_TIMEOUT_MS,
        open_timeout: REQUEST_TIMEOUT_MS,
        parse: false,
      });

      setHeaders(event, filterHeaders(response.headers));
      setResponseStatus(event, response.statusCode || 200);

      const text = Buffer.isBuffer(response.body)
        ? response.body.toString("utf8")
        : String(response.body ?? "");

      const lines = text.split(/\r?\n/);
      const isMaster = text.includes("RESOLUTION=");
      const newLines = [];

      for (const line of lines) {
        if (line.startsWith("#")) {
          if (line.startsWith("#EXT-X-KEY:")) {
            newLines.push(rewriteKeyLine(line, fetchHeaders));
          } else {
            newLines.push(line);
          }
        } else if (isMaster && line.trim()) {
          const uri = new URL(line.trim(), source.url);
          newLines.push(proxyUrl(uri.href, fetchHeaders, ".m3u8"));
        } else if (!isMaster && /\w+/.test(line)) {
          const uri = new URL(line.trim(), source.url);
          newLines.push(proxyUrl(uri.href, fetchHeaders, ".ts"));
        } else {
          newLines.push(line);
        }
      }

      return formattedResponse(event, newLines.join("\n"));
    } catch {
      setResponseStatus(event, 502);
      return send(event, "Playlist request error");
    }
  } else {
    try {
      const stream = needle.get(source.url, {
        headers: fetchHeaders,
        follow_max: 5,
        response_timeout: REQUEST_TIMEOUT_MS,
        open_timeout: REQUEST_TIMEOUT_MS,
      });

      event.node.req.on("close", () => {
        if (!stream.destroyed) stream.destroy();
      });

      await new Promise((resolve, reject) => {
        stream.once("response", (res) => {
          setHeaders(event, filterHeaders(res.headers));
          setHeader(event, "Access-Control-Allow-Origin", ALLOWED_ORIGIN);
          setHeader(event, "Access-Control-Allow-Headers", "*");
          setHeader(event, "Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
          setResponseStatus(event, res.statusCode || 200);
          resolve();
        });
        stream.once("err", reject);
        stream.once("error", reject);
      });

      return sendStream(event, stream);
    } catch {
      if (!event.node.res.headersSent) {
        setResponseStatus(event, 502);
      }
      return send(event, "Request error");
    }
  }
});

const app = createApp();
const router = createRouter();

router.get("/api/proxy", proxyHandler);
router.get("/api/proxy/", proxyHandler);
router.head("/api/proxy", proxyHandler);
router.head("/api/proxy/", proxyHandler);
router.options("/api/proxy", proxyHandler);
router.options("/api/proxy/", proxyHandler);

app.use(router);

const server = http.createServer(toNodeListener(app));

server.listen(PORT, HOST, () => {
  console.log(`HLS proxy (h3 + needle) listening on http://${HOST}:${PORT}/api/proxy`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
