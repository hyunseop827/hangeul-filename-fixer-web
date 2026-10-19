#!/usr/bin/env node
// Mail round trip: sends a fixed-files.zip to your own Gmail address through the Gmail API, then reads the message
// back and checks that
//   1. the attachment's name in the received message's raw MIME (Content-Disposition filename, Content-Type name)
//      is exactly "fixed-files.zip", in plain ASCII;
//   2. the attachment, downloaded through the API, is byte for byte the ZIP that was sent;
//   3. that ZIP passes scripts/zip-inspect.mjs (NFC names with the UTF-8 flag, Windows-safe) with the same entries.
// The result is saved as JSON under results/mail-roundtrip/, and --update-table writes it into the /mail-test/ table
// (site/data/mail-test.json).
//
// Nothing is sent unless you pass --send. Without it the script is a dry run: it builds the ZIP, checks it and
// shows the message it would send, with no network access at all.
//
//   node scripts/mail-roundtrip.mjs                      # dry run
//   node scripts/mail-roundtrip.mjs --send               # send to yourself and check
//   node scripts/mail-roundtrip.mjs --send --zip ~/Downloads/fixed-files.zip   # a ZIP downloaded from the site
//   node scripts/mail-roundtrip.mjs --send --update-table
//
// One-time setup (see README): a Google Cloud project with the Gmail API enabled and an OAuth client of type
// "Desktop app", saved as scripts/mail-roundtrip.client.json (or passed with --client). The first --send opens the
// browser for consent; the refresh token is kept in scripts/mail-roundtrip.local.json. Both files are git-ignored.
// Scopes: gmail.send (to send) and gmail.readonly (to read the message back).
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makePlan } from "../src/lib/plan.js";
import { createZip } from "../src/lib/zip-write.js";
import { inspectZip } from "./zip-inspect.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
export const attachmentName = "fixed-files.zip";
const scopes = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
const gmail = "https://gmail.googleapis.com";

// ---------------------------------------------------------------------------------------------------------------
// The ZIP

/** Names as a Mac hands them over: decomposed Hangul, characters Windows forbids, a device name, a folder. */
export function sampleItems() {
  const nfd = (text) => text.normalize("NFD");
  const time = Date.UTC(2026, 9, 1, 3, 0, 0);
  const file = (path, text) => ({ path: path.split("/"), blob: new Blob([text]), lastModified: time });
  return [
    file(`${nfd("과제")}/${nfd("1주차")}/${nfd("보고서")}.hwp`, "hwp"),
    file(nfd("홍길동_레포트_진짜최종.hwp"), "report"),
    file("보고서: 최종?.pdf", "pdf"),
    file("CON.txt", "con"),
    file(`${nfd("사진")}.jpg`, "jpg")
  ];
}

/** @returns {Promise<{ bytes: Uint8Array, entries: string[], source: string }>} */
export async function sampleZip() {
  const plan = makePlan(sampleItems());
  const bytes = new Uint8Array(await (await createZip(plan.entries)).arrayBuffer());
  return { bytes, entries: plan.entries.map((entry) => entry.name), source: "generated with src/lib (same code as the site)" };
}

// ---------------------------------------------------------------------------------------------------------------
// MIME

/**
 * A multipart/mixed message with a short text and the ZIP as an attachment named plainly in ASCII.
 * @param {{ to: string, subject: string, text: string, attachment: Uint8Array, boundary?: string }} message
 */
export function buildMessage({ to, subject, text, attachment, boundary = `hff-${randomBytes(12).toString("hex")}` }) {
  const lines = (base64) => base64.match(/.{1,76}/g)?.join("\r\n") ?? "";
  const mime = [
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    lines(Buffer.from(text, "utf8").toString("base64")),
    `--${boundary}`,
    `Content-Type: application/zip; name="${attachmentName}"`,
    `Content-Disposition: attachment; filename="${attachmentName}"`,
    "Content-Transfer-Encoding: base64",
    "",
    lines(Buffer.from(attachment).toString("base64")),
    `--${boundary}--`,
    ""
  ].join("\r\n");
  return Buffer.from(mime, "utf8");
}

/**
 * @typedef {{ name: string, value: string }} Header
 * @typedef {{ headers: Header[], body: Buffer, parts: MimePart[] }} MimePart
 */

/**
 * A small MIME parser: headers (unfolded), and for multipart bodies the parts, recursively. Bodies stay encoded;
 * decodeBody() decodes them.
 * @param {Buffer} raw
 * @returns {MimePart}
 */
export function parseMime(raw) {
  const text = raw.toString("latin1");
  const split = /\r?\n\r?\n/.exec(text);
  const headerText = split ? text.slice(0, split.index) : text;
  const bodyStart = split ? split.index + split[0].length : text.length;
  const headers = headerText
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)
    .filter((line) => line.includes(":"))
    .map((line) => ({ name: line.slice(0, line.indexOf(":")).trim().toLowerCase(), value: line.slice(line.indexOf(":") + 1).trim() }));
  const body = raw.subarray(bodyStart);
  /** @type {MimePart} */
  const part = { headers, body, parts: [] };

  const type = parseHeaderValue(header(part, "content-type") ?? "text/plain");
  const boundary = type.params.boundary?.decoded;
  if (type.value.startsWith("multipart/") && boundary) {
    const bodyText = body.toString("latin1");
    const delimiter = `--${boundary}`;
    const pieces = bodyText.split(new RegExp(`(?:^|\\r?\\n)${escapeRegExp(delimiter)}(?:--)?[ \\t]*(?=\\r?\\n|$)`));
    // The first piece is the preamble and the last the epilogue.
    for (const piece of pieces.slice(1, -1)) {
      part.parts.push(parseMime(Buffer.from(piece.replace(/^\r?\n/, ""), "latin1")));
    }
  }
  return part;
}

/** @param {MimePart} part @param {string} name */
export function header(part, name) {
  return part.headers.find((entry) => entry.name === name)?.value;
}

/**
 * A header value and its parameters. Each parameter keeps its raw text and how it was encoded: a plain (quoted or
 * token) value, RFC 2231 ("filename*=UTF-8''...", possibly in pieces) or RFC 2047 words ("=?UTF-8?B?...?=").
 * @param {string} value
 * @returns {{ value: string, params: Record<string, { raw: string, decoded: string, encoding: "none" | "rfc2231" | "rfc2047" }> }}
 */
export function parseHeaderValue(value) {
  const [main, ...rest] = splitParams(value);
  /** @type {Record<string, { raw: string, decoded: string, encoding: "none" | "rfc2231" | "rfc2047" }>} */
  const params = {};
  /** @type {Record<string, Array<{ index: number, text: string, encoded: boolean }>>} */
  const continued = {};

  for (const item of rest) {
    const equals = item.indexOf("=");
    if (equals < 0) continue;
    const key = item.slice(0, equals).trim().toLowerCase();
    let raw = item.slice(equals + 1).trim();
    if (raw.startsWith('"') && raw.endsWith('"')) {
      raw = raw.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    const piece = /^([^*]+)\*(\d+)(\*?)$/.exec(key);
    if (piece) {
      (continued[piece[1]] ??= []).push({ index: Number(piece[2]), text: raw, encoded: piece[3] === "*" });
    } else if (key.endsWith("*")) {
      params[key.slice(0, -1)] = { raw, decoded: decodeRfc2231(raw), encoding: "rfc2231" };
    } else if (/=\?[^?]+\?[bBqQ]\?[^?]*\?=/.test(raw)) {
      params[key] = { raw, decoded: decodeRfc2047(raw), encoding: "rfc2047" };
    } else {
      params[key] = { raw, decoded: raw, encoding: "none" };
    }
  }
  for (const [key, pieces] of Object.entries(continued)) {
    pieces.sort((a, b) => a.index - b.index);
    const raw = pieces.map((piece) => piece.text).join("");
    const encoded = pieces.some((piece) => piece.encoded);
    params[key] = { raw, decoded: encoded ? decodeRfc2231(raw) : raw, encoding: encoded ? "rfc2231" : "none" };
  }
  return { value: main.trim().toLowerCase(), params };
}

/** @param {MimePart} part */
export function decodeBody(part) {
  const encoding = (header(part, "content-transfer-encoding") ?? "7bit").toLowerCase();
  if (encoding === "base64") {
    return Buffer.from(part.body.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  }
  if (encoding === "quoted-printable") {
    const text = part.body.toString("latin1").replace(/=\r?\n/g, "");
    return Buffer.from(text.replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1");
  }
  return part.body;
}

/** Every part with a Content-Disposition of "attachment" or a file name. @param {MimePart} part @returns {MimePart[]} */
export function attachments(part) {
  if (part.parts.length > 0) {
    return part.parts.flatMap(attachments);
  }
  const disposition = header(part, "content-disposition");
  const type = parseHeaderValue(header(part, "content-type") ?? "");
  return disposition?.toLowerCase().startsWith("attachment") || type.params.name ? [part] : [];
}

// ---------------------------------------------------------------------------------------------------------------
// Checks

/**
 * @typedef {{ id: string, ok: boolean, detail: string }} Check
 * @param {{ sent: Uint8Array, entries: string[], raw: Buffer, gmailFilename?: string, downloaded?: Uint8Array }} input
 * @returns {Check[]}
 */
export function checkReceived({ sent, entries, raw, gmailFilename, downloaded }) {
  /** @type {Check[]} */
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok, detail });
  const found = attachments(parseMime(raw));
  add("one-attachment", found.length === 1, `${found.length} attachment(s) in the received message`);
  const part = found[0];
  if (!part) {
    return checks;
  }

  const disposition = parseHeaderValue(header(part, "content-disposition") ?? "");
  const filename = disposition.params.filename;
  add(
    "disposition-filename",
    filename?.encoding === "none" && filename.raw === attachmentName,
    filename ? `Content-Disposition filename=${JSON.stringify(filename.raw)} (${filename.encoding})` : "no filename parameter"
  );
  const name = parseHeaderValue(header(part, "content-type") ?? "").params.name;
  add(
    "content-type-name",
    !name || (name.encoding === "none" && name.raw === attachmentName),
    name ? `Content-Type name=${JSON.stringify(name.raw)} (${name.encoding})` : "no name parameter (fine)"
  );
  if (gmailFilename !== undefined) {
    add("gmail-filename", gmailFilename === attachmentName, `Gmail shows the attachment as ${JSON.stringify(gmailFilename)}`);
  }

  const sentHash = sha256(sent);
  const mimeBytes = decodeBody(part);
  add("mime-bytes", sha256(mimeBytes) === sentHash, `attachment in the raw message: ${mimeBytes.length} bytes, sha256 ${sha256(mimeBytes).slice(0, 16)}…`);

  const zip = downloaded ?? new Uint8Array(mimeBytes);
  if (downloaded) {
    add("download-bytes", sha256(downloaded) === sentHash, `downloaded attachment: ${downloaded.length} bytes, sha256 ${sha256(downloaded).slice(0, 16)}…`);
  }
  const report = inspectZip(zip);
  add("zip-inspect", report.ok, report.ok ? `${report.entries.length} entries, all NFC with the UTF-8 flag` : report.errors.join("; "));
  const names = report.entries.map((entry) => entry.name);
  add("zip-entries", JSON.stringify(names) === JSON.stringify(entries), `entries: ${names.join(", ")}`);
  return checks;
}

/**
 * Writes the result into the /mail-test/ table: the "Gmail API (스크립트)" row for fixed-files.zip.
 * @param {{ result: "ok" | "broken", date: string, checks: Check[], entries: string[] }} outcome
 * @param {string} file site/data/mail-test.json
 */
export function updateMailTest(outcome, file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  let row = data.rows.find((candidate) => candidate.browser === "Gmail API (스크립트)" && candidate.attached === "이 사이트의 fixed-files.zip");
  if (!row) {
    row = { browser: "Gmail API (스크립트)", service: "Gmail", attached: "이 사이트의 fixed-files.zip" };
    data.rows.push(row);
  }
  const failed = outcome.checks.filter((check) => !check.ok).map((check) => check.id);
  row.result = outcome.result;
  row.evidence = "script";
  row.checked = `${outcome.date}, 메일 왕복 스크립트`;
  row.note =
    outcome.result === "ok"
      ? `받은 메일의 첨부 이름이 ${attachmentName} 그대로이고, 내려받은 ZIP이 보낸 것과 같으며 안의 이름 ${outcome.entries.length}개가 모두 완성형`
      : `실패한 검사: ${failed.join(", ")}`;
  data.updated = outcome.date;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

// ---------------------------------------------------------------------------------------------------------------
// Gmail API (only with --send)

/** @param {string} clientFile */
async function accessToken(clientFile) {
  if (!existsSync(clientFile)) {
    throw new Error(`OAuth client file not found: ${clientFile}\nSee README, "메일 왕복 스크립트".`);
  }
  const json = JSON.parse(readFileSync(clientFile, "utf8"));
  const client = json.installed ?? json.web ?? json;
  if (!client.client_id || !client.client_secret) {
    throw new Error(`${clientFile} has no client_id/client_secret (download the "Desktop app" OAuth client JSON)`);
  }
  const tokenFile = join(root, "scripts", "mail-roundtrip.local.json");
  if (existsSync(tokenFile)) {
    const { refresh_token: refreshToken } = JSON.parse(readFileSync(tokenFile, "utf8"));
    if (refreshToken) {
      const token = await tokenRequest({ client_id: client.client_id, client_secret: client.client_secret, refresh_token: refreshToken, grant_type: "refresh_token" });
      return token.access_token;
    }
  }

  // First run: consent in the browser, the code comes back to a one-off server on 127.0.0.1.
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(16).toString("hex");
  const { code, redirectUri } = await new Promise((resolveCode, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.searchParams.get("state") !== state) {
        response.writeHead(400).end("state mismatch");
        return;
      }
      const received = url.searchParams.get("code");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(received ? "<p>권한을 받았습니다. 이 창을 닫고 터미널로 돌아가세요.</p>" : "<p>권한을 받지 못했습니다.</p>");
      server.close();
      if (received) resolveCode({ code: received, redirectUri: `http://127.0.0.1:${port}` });
      else reject(new Error(`consent failed: ${url.searchParams.get("error")}`));
    });
    let port = 0;
    server.listen(0, "127.0.0.1", () => {
      port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      auth.search = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: `http://127.0.0.1:${port}`,
        response_type: "code",
        scope: scopes.join(" "),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        access_type: "offline",
        prompt: "consent",
        state
      }).toString();
      console.log(`Open this address to allow sending and reading mail (it may open by itself):\n${auth}\n`);
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
      execFile(opener, [auth.toString()], () => {});
    });
  });
  const token = await tokenRequest({
    client_id: client.client_id,
    client_secret: client.client_secret,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    grant_type: "authorization_code"
  });
  writeFileSync(tokenFile, `${JSON.stringify({ refresh_token: token.refresh_token }, null, 2)}\n`);
  chmodSync(tokenFile, 0o600);
  return token.access_token;
}

/** @param {Record<string, string>} form */
async function tokenRequest(form) {
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams(form) });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`token request failed: ${body.error} ${body.error_description ?? ""}`);
  }
  return body;
}

/** @param {string} token @param {string} path @param {RequestInit} [init] */
async function api(token, path, init = {}) {
  const response = await fetch(`${gmail}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`Gmail API ${path}: ${response.status} ${body.error?.message ?? ""}`);
  }
  return body;
}

/** @param {any} payload @returns {any[]} */
function payloadParts(payload) {
  return payload ? [payload, ...(payload.parts ?? []).flatMap(payloadParts)] : [];
}

// ---------------------------------------------------------------------------------------------------------------

/** The message with each base64 body shown as one line. @param {string} mime */
function foldBase64(mime) {
  const shown = [];
  let run = 0;
  for (const line of mime.split("\r\n")) {
    if (/^[A-Za-z0-9+/=]{16,}$/.test(line)) {
      run += 1;
      continue;
    }
    if (run > 0) {
      shown.push(`  … ${run} line(s) of base64`);
      run = 0;
    }
    shown.push(line);
  }
  return shown.join("\n");
}

/** @param {Uint8Array} bytes */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** @param {string} text */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Splits at semicolons outside quotes. @param {string} value */
function splitParams(value) {
  const items = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\" && quoted) {
      current += character + (value[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (character === '"') quoted = !quoted;
    if (character === ";" && !quoted) {
      items.push(current);
      current = "";
    } else {
      current += character;
    }
  }
  items.push(current);
  return items;
}

/** "UTF-8''%ED%95%9C" → "한". @param {string} raw */
function decodeRfc2231(raw) {
  const match = /^([^']*)'[^']*'(.*)$/.exec(raw);
  const charset = (match?.[1] || "utf-8").toLowerCase();
  const bytes = Buffer.from((match ? match[2] : raw).replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1");
  return new TextDecoder(charset).decode(bytes);
}

/** "=?UTF-8?B?7ZWc?=" → "한". @param {string} raw */
function decodeRfc2047(raw) {
  return raw.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=\s*/g, (_, charset, kind, text) => {
    const bytes =
      kind.toUpperCase() === "B"
        ? Buffer.from(text, "base64")
        : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (__, hex) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1");
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  });
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const options = { send: false, updateTable: false, zip: null, client: join(root, "scripts", "mail-roundtrip.client.json"), timeout: 90 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--send") options.send = true;
    else if (argument === "--update-table") options.updateTable = true;
    else if (argument === "--zip") options.zip = resolve(argv[++index] ?? "");
    else if (argument === "--client") options.client = resolve(argv[++index] ?? "");
    else if (argument === "--timeout") options.timeout = Number(argv[++index]);
    else throw new Error(`unknown option ${argument}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const zip = options.zip
    ? (() => {
        const bytes = new Uint8Array(readFileSync(options.zip));
        return { bytes, entries: inspectZip(bytes).entries.map((entry) => entry.name), source: options.zip };
      })()
    : await sampleZip();

  const before = inspectZip(zip.bytes);
  console.log(`ZIP: ${zip.source}\n  ${zip.bytes.length} bytes, ${zip.entries.length} entries: ${zip.entries.join(", ")}`);
  if (!before.ok) {
    throw new Error(`the ZIP fails zip-inspect before sending:\n  ${before.errors.join("\n  ")}`);
  }

  const token = randomBytes(6).toString("hex");
  const date = new Date().toISOString();
  const subject = `[hff-roundtrip] ${date} ${token}`;
  const text = `한글 파일명 정리기 메일 왕복 검사입니다. 이 메일은 scripts/mail-roundtrip.mjs가 보냈습니다.\n${token}\n`;

  if (!options.send) {
    const message = buildMessage({ to: "(your Gmail address)", subject, text, attachment: zip.bytes });
    console.log(`\nDry run. This message would be sent to your own address (base64 bodies folded):\n${foldBase64(message.toString("utf8"))}`);
    console.log("\n시험 실행이라 메일을 보내지 않았습니다. 보내려면 --send 를 붙여 직접 실행하세요.");
    return;
  }

  const access = await accessToken(options.client);
  const { emailAddress } = await api(access, "/gmail/v1/users/me/profile");
  const message = buildMessage({ to: emailAddress, subject, text, attachment: zip.bytes });
  const sent = await api(access, "/upload/gmail/v1/users/me/messages/send?uploadType=media", {
    method: "POST",
    headers: { "Content-Type": "message/rfc822" },
    body: message
  });
  console.log(`Sent to yourself (message ${sent.id}). Waiting for it to arrive…`);

  // The copy in the inbox, found by the token in the subject.
  let received = null;
  const deadline = Date.now() + options.timeout * 1000;
  while (!received && Date.now() < deadline) {
    const list = await api(access, `/gmail/v1/users/me/messages?q=${encodeURIComponent(`subject:${token} in:inbox`)}`);
    received = list.messages?.[0] ?? null;
    if (!received) await new Promise((wait) => setTimeout(wait, 3000));
  }
  if (!received) {
    throw new Error(`the message did not reach the inbox within ${options.timeout} s`);
  }

  const raw = Buffer.from((await api(access, `/gmail/v1/users/me/messages/${received.id}?format=raw`)).raw, "base64url");
  const full = await api(access, `/gmail/v1/users/me/messages/${received.id}?format=full`);
  const part = payloadParts(full.payload).find((candidate) => candidate.filename && candidate.body?.attachmentId);
  const downloaded = part
    ? new Uint8Array(Buffer.from((await api(access, `/gmail/v1/users/me/messages/${received.id}/attachments/${part.body.attachmentId}`)).data, "base64url"))
    : undefined;

  const checks = checkReceived({ sent: zip.bytes, entries: zip.entries, raw, gmailFilename: part?.filename, downloaded });
  const result = checks.every((check) => check.ok) ? "ok" : "broken";
  for (const check of checks) {
    console.log(`  ${check.ok ? "ok  " : "FAIL"} ${check.id}: ${check.detail}`);
  }
  console.log(`\nResult: ${result}`);

  const record = {
    version: 1,
    checkedAt: date,
    method: "Gmail API, sent to the same account",
    zip: { source: zip.source, bytes: zip.bytes.length, sha256: sha256(zip.bytes), entries: zip.entries },
    message: { id: received.id, subject },
    checks,
    result
  };
  const folder = join(root, "results", "mail-roundtrip");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`Saved ${file}`);

  if (options.updateTable) {
    updateMailTest({ result, date: date.slice(0, 10), checks, entries: zip.entries }, join(root, "site", "data", "mail-test.json"));
    console.log("Updated site/data/mail-test.json (rebuild the site to see it).");
  }
  process.exitCode = result === "ok" ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
