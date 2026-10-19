#!/usr/bin/env node
// Serves dist/ close to the way the deployed site (Cloudflare Workers static assets) does, including the headers in dist/_headers (so the CSP is in force during
// E2E tests and local checks) and compression (so Lighthouse measures what visitors get). For local use only.
//
//   npm run serve            # http://127.0.0.1:4173
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createBrotliCompress, createGzip } from "node:zlib";
import { extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const port = Number(process.env.PORT ?? 4173);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".json": "application/json"
};

/** Rules of _headers: a path pattern ("/*" style) followed by indented "Name: value" lines. */
function readHeaderRules() {
  const file = join(dist, "_headers");
  if (!existsSync(file)) {
    return [];
  }
  const rules = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\S/.test(line)) {
      rules.push({ pattern: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`), headers: [] });
    } else if (line.trim() && rules.length > 0) {
      const colon = line.indexOf(":");
      rules.at(-1)?.headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
    }
  }
  return rules;
}

const rules = readHeaderRules();

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400).end("Bad request");
    return;
  }
  // posix.normalize of an absolute path never climbs above "/", so the file stays inside dist/.
  const clean = posix.normalize(`/${decoded}`);
  let path = clean.endsWith("/") ? `${clean}index.html` : clean;
  let file = join(dist, path);
  // A backslash is a separator on Windows; whatever the path says, the file must be inside dist/.
  if (!file.startsWith(dist)) {
    response.writeHead(404).end("Not found");
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) {
    // 307, as Workers answers /why with /why/.
    response.writeHead(307, { Location: encodeURI(`${clean}/`) }).end();
    return;
  }
  const status = existsSync(file) ? 200 : 404;
  if (status === 404) {
    file = join(dist, "404.html");
  }

  for (const rule of rules) {
    if (rule.pattern.test(url.pathname)) {
      for (const [name, value] of rule.headers) {
        response.setHeader(name, value);
      }
    }
  }
  response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
  if (!existsSync(file)) {
    response.writeHead(404).end("Not found");
    return;
  }
  const accepted = String(request.headers["accept-encoding"] ?? "");
  const compressible = /^(text\/|application\/(json|xml)|image\/svg)/.test(String(response.getHeader("Content-Type")));
  const encoding = !compressible ? null : /\bbr\b/.test(accepted) ? "br" : /\bgzip\b/.test(accepted) ? "gzip" : null;
  if (encoding) {
    response.setHeader("Content-Encoding", encoding);
    response.setHeader("Vary", "Accept-Encoding");
  }
  response.writeHead(status);
  const stream = createReadStream(file);
  if (encoding === "br") stream.pipe(createBrotliCompress()).pipe(response);
  else if (encoding === "gzip") stream.pipe(createGzip()).pipe(response);
  else stream.pipe(response);
}).listen(port, "127.0.0.1", () => {
  console.log(`Serving dist/ at http://127.0.0.1:${port}/`);
});
