import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createCollectionStore, StorePersistenceError } from "../../packages/adapter-kit/dist/index.js";
import { createSitepingHandler } from "../../packages/server/dist/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ORIGIN = "http://127.0.0.1:1425";
const WORKSPACE = "http://127.0.0.1:1420";
const PROJECT = "openbb-workspace";
const COOKIE = "siteping_openbb";
const ORIGINS = new Set([ORIGIN, WORKSPACE]);
const DATE_FIELDS = new Set(["createdAt", "updatedAt", "resolvedAt"]);

function equal(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createFileStore(dataDir) {
  const path = join(dataDir, "feedback.json");
  return createCollectionStore({
    load: () =>
      existsSync(path)
        ? JSON.parse(readFileSync(path, "utf8"), (key, value) =>
            DATE_FIELDS.has(key) && typeof value === "string" ? new Date(value) : value,
          )
        : [],
    persist: (records) => {
      try {
        const temporary = join(dataDir, "feedback.pending.json");
        writeFileSync(temporary, JSON.stringify(records), { mode: 0o600 });
        renameSync(temporary, path);
      } catch {
        throw new StorePersistenceError("The local feedback snapshot could not be saved");
      }
    },
    generateId: randomUUID,
    comments: true,
  });
}

function privateInput(input) {
  return {
    ...input,
    url: new URL(input.url, WORKSPACE).pathname,
    urlPattern: null,
    screenshotDataUrl: null,
    screenshotRegion: null,
    diagnostics: null,
    annotations: input.annotations.map((annotation) => ({
      ...annotation,
      textSnippet: "",
      textPrefix: "",
      textSuffix: "",
      neighborText: "",
    })),
  };
}

const LOGIN = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>OpenBB feedback - sign in</title>
<body style="font:16px system-ui;max-width:560px;margin:10vh auto;background:#151518;color:white">
<h1>OpenBB feedback</h1><p>Private, local SitePing inbox. No reports are sent to GitHub.</p>
<form action="/__siteping/login" method="post">
<label for="key">Local access key</label>
<input id="key" name="key" type="password" required autocomplete="current-password">
<button type="submit">Unlock inbox</button></form>
<p>The key is in the protected SitePing runtime directory, not in the application bundle.</p></body></html>`;

const INBOX = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenBB feedback inbox</title><body style="margin:0;background:#151518;color:white;font:14px system-ui">
<header style="padding:12px 20px"><a style="color:#67c9ff" href="${WORKSPACE}/app">Back to Workspace</a>
 &middot; Reports stay on this machine. Screenshots and diagnostics are disabled.</header>
<main id="root" style="height:calc(100vh - 45px)"></main>
<script type="module" src="/__siteping/inbox.js"></script></body></html>`;

export function createApp({ dataDir, password, assetsDir = join(HERE, "dist") }) {
  const session = createHmac("sha256", password).update("openbb-siteping-session").digest("base64url");
  const authenticated = (request) =>
    (request.headers.get("cookie") ?? "").split(";").some((value) => equal(value.trim(), `${COOKIE}=${session}`));
  const api = createSitepingHandler({
    store: createFileStore(dataDir),
    maxBodyBytes: 128 * 1024,
    allowedOrigins: [...ORIGINS],
    access: {
      authenticate: (request) => (authenticated(request) ? { local: true } : null),
      authorize: ({ projectName }) => projectName === PROJECT,
      canReadAuthorEmail: () => false,
      canCommentAsTeam: () => true,
    },
    beforeCreate: privateInput,
    logger: { error: () => console.error("SitePing API operation failed; request details omitted.") },
  });
  return async (request) => {
    const url = new URL(request.url);
    if (!ORIGINS.has(url.origin)) return new Response(null, { status: 403 });
    const origin = request.headers.get("origin");
    if (
      (origin && !ORIGINS.has(origin)) ||
      (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !ORIGINS.has(origin))
    ) {
      return new Response(null, { status: 403 });
    }
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({ service: "openbb-siteping", ready: true }, { headers });
    }
    if (url.pathname === "/__siteping/login" && request.method === "POST") {
      const reader = request.body?.getReader();
      const chunks = [];
      let size = 0;
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024) {
            await reader.cancel();
            return new Response(null, { status: 413, headers });
          }
          chunks.push(Buffer.from(value));
        }
      }
      const key = new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("key") ?? "";
      if (!equal(key, password)) return new Response("Access denied", { status: 401, headers });
      return new Response(null, {
        status: 303,
        headers: {
          ...headers,
          Location: "/__siteping/",
          "Set-Cookie": `${COOKIE}=${session}; Path=/__siteping; HttpOnly; SameSite=Strict; Max-Age=2592000`,
        },
      });
    }
    if (url.pathname === "/__siteping/api") {
      const method = ["GET", "POST", "PATCH", "DELETE", "OPTIONS"].find((name) => name === request.method);
      if (!method) return new Response(null, { status: 405, headers });
      const response = await api[method](request);
      for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
      return response;
    }
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(null, { status: 302, headers: { ...headers, Location: "/__siteping/" } });
    }
    if (url.pathname === "/__siteping/" && request.method === "GET") {
      return new Response(authenticated(request) ? INBOX : LOGIN, {
        headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" },
      });
    }
    const asset = {
      "/__siteping/widget.js": "widget.js",
      "/__siteping/inbox.js": "inbox.js",
    }[url.pathname];
    if (asset && request.method === "GET") {
      return new Response(readFileSync(join(assetsDir, asset)), {
        headers: { ...headers, "Content-Type": "application/javascript; charset=utf-8" },
      });
    }
    return new Response(null, { status: 404, headers });
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: This standalone Windows runtime is not a cached Turbo task.
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error("Run the checked-in Windows startup script");
  const dataDir = join(localAppData, "OpenBB-dev", "siteping");
  if (!existsSync(dataDir)) throw new Error("Run scripts/start-openbb.ps1 first to protect the data directory");
  const accessPath = join(dataDir, "access.json");
  if (!existsSync(accessPath)) {
    writeFileSync(accessPath, JSON.stringify({ password: randomBytes(32).toString("base64url") }), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const { password } = JSON.parse(readFileSync(accessPath, "utf8"));
  if (typeof password !== "string" || password.length < 40) throw new Error("Invalid local access configuration");
  const app = createApp({ dataDir, password });
  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const url = `http://${req.headers.host}${req.url}`;
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      const request = new Request(url, {
        method,
        headers,
        ...(!["GET", "HEAD"].includes(method) ? { body: Readable.toWeb(req), duplex: "half" } : {}),
      });
      const response = await app(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end("Local feedback request failed");
    }
  });
  server.listen(1425, "127.0.0.1", () => console.log(`SitePing inbox ready at ${ORIGIN}`));
}
