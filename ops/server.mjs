/**
 * IT club maintenance site: the server's health at a glance.
 *
 * Listens on 127.0.0.1 only. Caddy sits in front of it, does HTTPS and asks
 * every visitor for their member login (see install.sh). Caddy passes the
 * member's name in X-Auth-User.
 *
 * Run: node ops/server.mjs    (PORT, default 3200)
 */
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getHealth, runBackup } from "./lib/health.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3200);
const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/shield.png": ["shield.png", "image/png"],
};
const HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};
let lastBackup = 0;

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { ...HEADERS, "Content-Type": type });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

/** A button press must come from this site's own page, not from another site. */
function sameSite(req) {
  const origin = req.headers.origin;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  try {
    return Boolean(origin && host && new URL(origin).host === host);
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const who = String(req.headers["x-auth-user"] || "").slice(0, 40);
  try {
    if (req.method === "GET" && FILES[url.pathname]) {
      const [file, type] = FILES[url.pathname];
      return send(res, 200, await fs.readFile(path.join(HERE, "public", file)), type);
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      return send(res, 200, { ...(await getHealth()), member: who || null });
    }
    if (req.method === "POST" && url.pathname === "/api/backup") {
      if (!sameSite(req)) return send(res, 403, { ok: false, message: "Refused." });
      if (Date.now() - lastBackup < 5 * 60_000) {
        return send(res, 429, { ok: false, message: "A backup was made in the last 5 minutes. Please wait." });
      }
      lastBackup = Date.now();
      const result = await runBackup();
      console.log(`${new Date().toISOString()} backup by ${who || "unknown"}: ${result.message}`);
      return send(res, result.ok ? 200 : 500, result);
    }
    send(res, 404, { message: "Not found" });
  } catch (err) {
    console.error(err);
    send(res, 500, { message: "Something went wrong reading the server." });
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`IT club maintenance site on 127.0.0.1:${PORT}`));
