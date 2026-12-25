#!/usr/bin/env node
// Mail round trip: sends a fixed-files.zip through the Gmail API, then reads the received message and checks that
//   1. the attachment's name in the received message's raw MIME (Content-Disposition filename, Content-Type name)
//      is exactly "fixed-files.zip", in plain ASCII, given once;
//   2. the attachment, downloaded through the API, is byte for byte the ZIP that was sent;
//   3. that ZIP passes scripts/zip-inspect.mjs (NFC names with the UTF-8 flag, Windows-safe) with the same entries.
// It does not look at a Windows screen. The result is saved as JSON under results/mail-roundtrip/, and
// --update-table writes it into the /mail-test/ table (site/data/mail-test.json).
//
// Nothing is sent unless you pass --send. Without it the script is a dry run: it builds the ZIP, checks it and
// shows the message it would send, with no network access at all.
//
//   node scripts/mail-roundtrip.mjs                      # dry run
//   node scripts/mail-roundtrip.mjs --send               # to your own address
//   node scripts/mail-roundtrip.mjs --send --to <second-gmail-address>   # to a second Gmail account, read there
//   node scripts/mail-roundtrip.mjs --send --zip ~/Downloads/fixed-files.zip   # a ZIP downloaded from the site
//   node scripts/mail-roundtrip.mjs --send --update-table
//
// Sent to your own address, Gmail probably keeps one message with both the SENT and INBOX labels, so what is read
// back may be the sent message itself; the results record whether it was. --to sends to a second Gmail account and
// reads the copy that account received, which is the stronger check.
//
// One-time setup (see docs/mail-roundtrip.md): a Google Cloud project with the Gmail API enabled and an OAuth client
// of type "Desktop app", saved as scripts/mail-roundtrip.client.json (or passed with --client). The first --send
// opens the browser for consent (tick every box); the refresh token is kept in scripts/mail-roundtrip.local.json,
// and the second account's in scripts/mail-roundtrip.receiver.local.json. These files are git-ignored.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makePlan } from "../src/lib/plan.js";
import { createZip } from "../src/lib/zip-write.js";
import { inspectZip } from "./zip-inspect.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
export const attachmentName = "fixed-files.zip";
const sendScope = "https://www.googleapis.com/auth/gmail.send";
const readScope = "https://www.googleapis.com/auth/gmail.readonly";
const gmail = "https://gmail.googleapis.com";

/** What each check means, for the /mail-test/ table. */
const checkLabels = {
  "one-attachment": "첨부 1개",
  "headers-once": "첨부 헤더가 한 번씩",
  "disposition-filename": "Content-Disposition의 파일 이름",
  "content-type-name": "Content-Type의 이름",
  "gmail-filename": "Gmail이 보여 주는 첨부 이름",
  "mime-bytes": "메일 원본 속 첨부 내용",
  "download-bytes": "내려받은 첨부 내용",
  "zip-inspect": "ZIP 검사",
  "zip-entries": "ZIP 안 항목 목록"
};

// ---------------------------------------------------------------------------------------------------------------
// The ZIP

/** Names as a Mac hands them over: decomposed Hangul, characters Windows forbids, a device name, a folder. */
function sampleItems() {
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
 * @typedef {{ raw: string, decoded: string, encoding: "none" | "rfc2231" | "rfc2047", conflict: boolean }} Param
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
    const delimiter = escapeRegExp(`--${boundary}`);
    const closed = new RegExp(`(?:^|\\r?\\n)${delimiter}--[ \\t]*(?:\\r?\\n|$)`).test(bodyText);
    const pieces = bodyText.split(new RegExp(`(?:^|\\r?\\n)${delimiter}(?:--)?[ \\t]*(?=\\r?\\n|$)`));
    // The first piece is the preamble; after a closing delimiter the last is the epilogue. A message cut off before
    // its closing delimiter keeps its last part.
    for (const piece of pieces.slice(1, closed ? -1 : undefined)) {
      part.parts.push(parseMime(Buffer.from(piece.replace(/^\r?\n/, ""), "latin1")));
    }
  }
  return part;
}

/** The first header of that name. @param {MimePart} part @param {string} name */
export function header(part, name) {
  return part.headers.find((entry) => entry.name === name)?.value;
}

/**
 * A header value and its parameters. Each parameter keeps its raw text and how it was encoded: a plain (quoted or
 * token) value, RFC 2231 ("filename*=UTF-8''...", or in pieces "filename*0=") or RFC 2047 words ("=?UTF-8?B?...?=").
 * `conflict` is set when the same parameter is given more than once (say "filename" and "filename*").
 * @param {string} value
 * @returns {{ value: string, params: Record<string, Param> }}
 */
export function parseHeaderValue(value) {
  const [main, ...rest] = splitParams(value);
  /** @type {Record<string, Param>} */
  const params = {};
  /** @type {Record<string, Array<{ index: number, text: string }>>} */
  const continued = {};
  /** @param {string} key @param {Omit<Param, "conflict">} param */
  const set = (key, param) => {
    params[key] = { ...param, conflict: key in params };
  };

  for (const item of rest) {
    const equals = item.indexOf("=");
    if (equals < 0) continue;
    const key = item.slice(0, equals).trim().toLowerCase();
    let raw = item.slice(equals + 1).trim();
    if (raw.startsWith('"') && raw.endsWith('"')) {
      raw = raw.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    const piece = /^([^*]+)\*(\d+)\*?$/.exec(key);
    if (piece) {
      (continued[piece[1]] ??= []).push({ index: Number(piece[2]), text: raw });
    } else if (key.endsWith("*")) {
      set(key.slice(0, -1), { raw, decoded: decodeRfc2231(raw), encoding: "rfc2231" });
    } else if (/=\?[^?]+\?[bBqQ]\?[^?]*\?=/.test(raw)) {
      set(key, { raw, decoded: decodeRfc2047(raw), encoding: "rfc2047" });
    } else {
      set(key, { raw, decoded: raw, encoding: "none" });
    }
  }
  // Pieces are RFC 2231 whether or not they are percent-encoded.
  for (const [key, pieces] of Object.entries(continued)) {
    pieces.sort((a, b) => a.index - b.index);
    const raw = pieces.map((piece) => piece.text).join("");
    set(key, { raw, decoded: /^[^']*'[^']*'/.test(raw) ? decodeRfc2231(raw) : raw, encoding: "rfc2231" });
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
 * @typedef {{ id: keyof typeof checkLabels, ok: boolean, detail: string }} Check
 * @param {{ sent: Uint8Array, entries: string[], raw: Buffer, gmailFilename: string | undefined, downloaded: Uint8Array | undefined }} input
 *   gmailFilename and downloaded come from the API's view of the message; undefined means the API did not give one,
 *   which fails that check.
 * @returns {Check[]}
 */
export function checkReceived({ sent, entries, raw, gmailFilename, downloaded }) {
  /** @type {Check[]} */
  const checks = [];
  /** @param {keyof typeof checkLabels} id @param {boolean} ok @param {string} detail */
  const add = (id, ok, detail) => checks.push({ id, ok, detail });
  const found = attachments(parseMime(raw));
  add("one-attachment", found.length === 1, `${found.length} attachment(s) in the received message`);
  const part = found[0];
  if (!part) {
    return checks;
  }

  const repeated = ["content-disposition", "content-type"].filter((name) => part.headers.filter((entry) => entry.name === name).length > 1);
  add("headers-once", repeated.length === 0, repeated.length === 0 ? "each header once" : `repeated: ${repeated.join(", ")}`);

  const plain = (param) => param !== undefined && param.encoding === "none" && !param.conflict && param.raw === attachmentName;
  const describe = (param, label) => (param ? `${label}=${JSON.stringify(param.raw)} (${param.encoding}${param.conflict ? ", given twice" : ""})` : `no ${label}`);
  const filename = parseHeaderValue(header(part, "content-disposition") ?? "").params.filename;
  add("disposition-filename", plain(filename), describe(filename, "Content-Disposition filename"));
  const name = parseHeaderValue(header(part, "content-type") ?? "").params.name;
  add("content-type-name", !name || plain(name), describe(name, "Content-Type name"));
  add("gmail-filename", gmailFilename === attachmentName, gmailFilename === undefined ? "the API showed no attachment" : `Gmail shows the attachment as ${JSON.stringify(gmailFilename)}`);

  const sentHash = sha256(sent);
  const mimeBytes = decodeBody(part);
  add("mime-bytes", sha256(mimeBytes) === sentHash, `attachment in the raw message: ${mimeBytes.length} bytes, sha256 ${sha256(mimeBytes).slice(0, 16)}…`);
  add(
    "download-bytes",
    downloaded !== undefined && sha256(downloaded) === sentHash,
    downloaded === undefined ? "the attachment could not be downloaded" : `downloaded attachment: ${downloaded.length} bytes, sha256 ${sha256(downloaded).slice(0, 16)}…`
  );

  const report = inspectZip(downloaded ?? new Uint8Array(mimeBytes));
  add("zip-inspect", report.ok, report.ok ? `${report.entries.length} entries, all NFC with the UTF-8 flag` : report.errors.join("; "));
  const names = report.entries.map((entry) => entry.name);
  add("zip-entries", JSON.stringify(names) === JSON.stringify(entries), `entries: ${names.join(", ")}`);
  return checks;
}

/**
 * Writes the result into the /mail-test/ table (the script's row for this kind of run) and moves the page's date.
 * The row is the script's own row for that account or, when there is none, another "Gmail API" row for it (one sent
 * some other way through the API), which then gets the script's label.
 * @param {{ result: "ok" | "failed", date: string, checks: Check[], entries: string[], sameAccount: boolean }} outcome
 * @param {{ data: string, page: string }} files site/data/mail-test.json and site/pages/mail-test.html
 */
export function updateMailTest(outcome, files) {
  const data = JSON.parse(readFileSync(files.data, "utf8"));
  const service = outcome.sameAccount ? "Gmail (같은 계정으로)" : "Gmail (다른 계정으로)";
  const forThisRun = (candidate) => candidate.service === service && candidate.attached === "이 사이트의 fixed-files.zip";
  let row =
    data.rows.find((candidate) => forThisRun(candidate) && candidate.browser === "Gmail API (스크립트)") ??
    data.rows.find((candidate) => forThisRun(candidate) && candidate.browser.startsWith("Gmail API"));
  if (!row) {
    row = { browser: "Gmail API (스크립트)", service, attached: "이 사이트의 fixed-files.zip" };
    data.rows.push(row);
  }
  row.browser = "Gmail API (스크립트)";
  const failed = outcome.checks.filter((check) => !check.ok).map((check) => checkLabels[check.id] ?? check.id);
  const basis = outcome.sameAccount ? "Gmail에 저장된 메일 원본 기준(보낸 메일과 같은 메시지일 수 있음)" : "다른 계정이 받은 메일 원본 기준";
  row.result = outcome.result;
  row.evidence = "script";
  row.checked = outcome.date;
  row.note =
    outcome.result === "ok"
      ? `${basis}: 첨부 이름이 ${attachmentName} 그대로이고, 내려받은 ZIP이 보낸 것과 같으며 안의 이름 ${outcome.entries.length}개가 모두 완성형`
      : `${basis}, 통과하지 못한 검사: ${failed.join(", ")}`;
  data.updated = outcome.date;
  writeFileSync(files.data, `${JSON.stringify(data, null, 2)}\n`);

  const page = readFileSync(files.page, "utf8");
  writeFileSync(files.page, page.replace(/"updated": "\d{4}-\d{2}-\d{2}"/, `"updated": "${outcome.date}"`));
}

/** The date in Korea at that moment, as YYYY-MM-DD. @param {Date} now */
export function koreanDate(now) {
  return now.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
}

// ---------------------------------------------------------------------------------------------------------------
// Gmail API (only with --send)

/**
 * An access token with the given scopes, from a saved refresh token or, the first time, from consent in the browser.
 * @param {{ client_id: string, client_secret: string }} client @param {string} tokenFile @param {string[]} scopes
 * @param {string} who "보내는 계정" or "받는 계정", for the prompt
 */
async function accessToken(client, tokenFile, scopes, who) {
  if (existsSync(tokenFile)) {
    const { refresh_token: refreshToken } = JSON.parse(readFileSync(tokenFile, "utf8"));
    try {
      const token = await tokenRequest({ client_id: client.client_id, client_secret: client.client_secret, refresh_token: refreshToken, grant_type: "refresh_token" });
      requireScopes(token, scopes);
      return token.access_token;
    } catch (error) {
      // An expired or revoked token (apps in testing get 7-day refresh tokens): ask again.
      console.log(`The saved token for the ${who === "보내는 계정" ? "sending" : "receiving"} account no longer works (${error instanceof Error ? error.message : error}); asking for consent again.`);
      rmSync(tokenFile, { force: true });
    }
  }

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
      clearTimeout(timer);
      server.close();
      if (received) resolveCode({ code: received, redirectUri: `http://127.0.0.1:${port}` });
      else reject(new Error(`consent failed: ${url.searchParams.get("error")}`));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("no consent within 5 minutes"));
    }, 5 * 60 * 1000);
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
        prompt: "select_account consent",
        state
      }).toString();
      console.log(`Sign in with the ${who === "보내는 계정" ? "sending" : "receiving"} account (${who}) and tick every permission box:\n${auth}\n`);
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
  requireScopes(token, scopes);
  if (!token.refresh_token) {
    throw new Error("Google returned no refresh token; remove the app at https://myaccount.google.com/permissions and run again");
  }
  writeFileSync(tokenFile, `${JSON.stringify({ refresh_token: token.refresh_token }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  return token.access_token;
}

/** Google lets people untick single permissions; a token without one of them is refused before it is saved. */
function requireScopes(token, scopes) {
  const granted = new Set(String(token.scope ?? "").split(/\s+/));
  const missing = scopes.filter((scope) => !granted.has(scope));
  if (missing.length > 0) {
    throw new Error(`permission not granted: ${missing.join(", ")} (tick every box on the consent screen)`);
  }
}

/** @param {Record<string, string>} form */
async function tokenRequest(form) {
  const response = await request("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams(form) });
  const body = await readJson(response);
  if (!response.ok) {
    throw new Error(`token request failed: ${body.error ?? response.status} ${body.error_description ?? ""}`.trim());
  }
  return body;
}

/** @param {string} token @param {string} path @param {RequestInit} [init] */
async function api(token, path, init = {}) {
  const response = await request(`${gmail}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  const body = await readJson(response);
  if (!response.ok) {
    throw new Error(`Gmail API ${path.split("?")[0]}: ${response.status} ${body.error?.message ?? ""}`.trim());
  }
  return body;
}

/**
 * fetch with a 30-second limit, retried on 429 and 5xx (not for sending, which must not happen twice).
 * @param {string} url @param {RequestInit} init
 */
async function request(url, init) {
  const retry = !url.includes("/messages/send");
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
    if (!retry || attempt >= 3 || (response.status !== 429 && response.status < 500)) {
      return response;
    }
    await new Promise((wait) => setTimeout(wait, 1000 * 2 ** attempt));
  }
}

/** The body as JSON; an HTML error page becomes { error: "<status> ..." }. @param {Response} response */
async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: `${response.status} (not JSON: ${text.slice(0, 80).replace(/\s+/g, " ")})` };
  }
}

/** @param {any} payload @returns {any[]} */
function payloadParts(payload) {
  return payload ? [payload, ...(payload.parts ?? []).flatMap(payloadParts)] : [];
}

// ---------------------------------------------------------------------------------------------------------------

/** @param {Uint8Array} bytes */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** @param {string} text */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

/** "UTF-8''%ED%95%9C" → "한"; text in an unknown charset is kept as written. @param {string} raw */
function decodeRfc2231(raw) {
  const match = /^([^']*)'[^']*'(.*)$/.exec(raw);
  const charset = (match?.[1] || "utf-8").toLowerCase();
  const bytes = Buffer.from((match ? match[2] : raw).replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1");
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return raw;
  }
}

/** "=?UTF-8?B?7ZWc?=" → "한"; words in an unknown charset are kept as written. @param {string} raw */
function decodeRfc2047(raw) {
  return raw.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=\s*/g, (word, charset, kind, text) => {
    const bytes =
      kind.toUpperCase() === "B"
        ? Buffer.from(text, "base64")
        : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (__, hex) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1");
    try {
      return new TextDecoder(charset.toLowerCase()).decode(bytes);
    } catch {
      return word;
    }
  });
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = { send: false, updateTable: false, zip: null, to: null, client: join(root, "scripts", "mail-roundtrip.client.json"), timeout: 90 };
  const value = (index, flag) => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`${flag} needs a value`);
    }
    return next;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--send") options.send = true;
    else if (argument === "--update-table") options.updateTable = true;
    else if (argument === "--zip") options.zip = resolve(value(index++, argument));
    else if (argument === "--client") options.client = resolve(value(index++, argument));
    else if (argument === "--to") options.to = value(index++, argument);
    else if (argument === "--timeout") {
      options.timeout = Number(value(index++, argument));
      if (!Number.isFinite(options.timeout) || options.timeout <= 0) {
        throw new Error("--timeout needs a number of seconds above 0");
      }
    } else throw new Error(`unknown option ${argument}`);
  }
  if (options.to !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(options.to)) {
    throw new Error("--to needs an email address");
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const zip = options.zip
    ? (() => {
        const bytes = new Uint8Array(readFileSync(options.zip));
        return { bytes, entries: inspectZip(bytes).entries.map((entry) => entry.name), source: basename(options.zip) };
      })()
    : await sampleZip();

  const before = inspectZip(zip.bytes);
  console.log(`ZIP: ${zip.source}\n  ${zip.bytes.length} bytes, ${zip.entries.length} entries: ${zip.entries.join(", ")}`);
  if (!before.ok) {
    throw new Error(`the ZIP fails zip-inspect before sending:\n  ${before.errors.join("\n  ")}`);
  }

  const token = randomBytes(6).toString("hex");
  const now = new Date();
  const subject = `[hff-roundtrip] ${now.toISOString()} ${token}`;
  const text = `한글 파일명 정리기 메일 왕복 검사입니다. 이 메일은 scripts/mail-roundtrip.mjs가 보냈습니다.\n${token}\n`;

  if (!options.send) {
    const message = buildMessage({ to: options.to ?? "(your Gmail address)", subject, text, attachment: zip.bytes });
    console.log(`\nDry run. This message would be sent (base64 bodies folded):\n${foldBase64(message.toString("utf8"))}`);
    console.log("\n시험 실행이라 메일을 보내지 않았습니다. 보내려면 --send 를 붙여 직접 실행하세요.");
    return;
  }

  if (!existsSync(options.client)) {
    throw new Error(`OAuth client file not found: ${options.client}\nSee docs/mail-roundtrip.md, "처음 한 번 준비".`);
  }
  const json = JSON.parse(readFileSync(options.client, "utf8"));
  const client = json.installed ?? json.web ?? json;
  if (!client.client_id || !client.client_secret) {
    throw new Error(`${options.client} has no client_id/client_secret (download the "Desktop app" OAuth client JSON)`);
  }

  // Everything that can fail is checked before the mail goes out.
  const sender = await accessToken(client, join(root, "scripts", "mail-roundtrip.local.json"), [sendScope, readScope], "보내는 계정");
  const { emailAddress: from } = await api(sender, "/gmail/v1/users/me/profile");
  const sameAccount = options.to === null || options.to.toLowerCase() === from.toLowerCase();
  let reader = sender;
  if (!sameAccount) {
    reader = await accessToken(client, join(root, "scripts", "mail-roundtrip.receiver.local.json"), [readScope], "받는 계정");
    const { emailAddress: readerAddress } = await api(reader, "/gmail/v1/users/me/profile");
    if (readerAddress.toLowerCase() !== /** @type {string} */ (options.to).toLowerCase()) {
      throw new Error("the receiving token belongs to another account than --to; delete scripts/mail-roundtrip.receiver.local.json and run again");
    }
  }

  const message = buildMessage({ to: sameAccount ? from : /** @type {string} */ (options.to), subject, text, attachment: zip.bytes });
  const sent = await api(sender, "/upload/gmail/v1/users/me/messages/send?uploadType=media", {
    method: "POST",
    headers: { "Content-Type": "message/rfc822" },
    body: message
  });
  console.log(`Sent (message ${sent.id}). Waiting for it to arrive${sameAccount ? "" : " in the other account"}…`);

  let received = null;
  const deadline = Date.now() + options.timeout * 1000;
  const query = sameAccount ? `subject:${token} in:inbox` : `subject:${token}`;
  while (!received && Date.now() < deadline) {
    const list = await api(reader, `/gmail/v1/users/me/messages?includeSpamTrash=true&q=${encodeURIComponent(query)}`);
    received = list.messages?.[0] ?? null;
    if (!received) await new Promise((wait) => setTimeout(wait, 3000));
  }
  if (!received) {
    throw new Error(`the message did not arrive within ${options.timeout} s (look for "${token}" in the mailbox, spam included)`);
  }

  const raw = Buffer.from((await api(reader, `/gmail/v1/users/me/messages/${received.id}?format=raw`)).raw, "base64url");
  const full = await api(reader, `/gmail/v1/users/me/messages/${received.id}?format=full`);
  const part = payloadParts(full.payload).find((candidate) => candidate.filename);
  let downloaded;
  if (part?.body?.attachmentId) {
    const attachment = await api(reader, `/gmail/v1/users/me/messages/${received.id}/attachments/${part.body.attachmentId}`);
    downloaded = new Uint8Array(Buffer.from(attachment.data, "base64url"));
  } else if (part?.body?.data) {
    downloaded = new Uint8Array(Buffer.from(part.body.data, "base64url"));
  }

  const checks = checkReceived({ sent: zip.bytes, entries: zip.entries, raw, gmailFilename: part?.filename, downloaded });
  const result = checks.every((check) => check.ok) ? "ok" : "failed";
  for (const check of checks) {
    console.log(`  ${check.ok ? "ok  " : "FAIL"} ${check.id}: ${check.detail}`);
  }
  const sameMessage = sameAccount && sent.id === received.id;
  console.log(`\nResult: ${result}${sameMessage ? " (the message read back is the sent message itself)" : ""}`);

  const date = koreanDate(now);
  const record = {
    version: 1,
    checkedAt: now.toISOString(),
    method: sameAccount ? "Gmail API, sent to the same account" : "Gmail API, sent to a second Gmail account and read there",
    sameAccount,
    sameMessage,
    receivedLabels: full.labelIds ?? [],
    zip: { source: zip.source, bytes: zip.bytes.length, sha256: sha256(zip.bytes), entries: zip.entries },
    message: { sentId: sent.id, receivedId: received.id, subject },
    checks,
    result
  };
  const folder = join(root, "results", "mail-roundtrip");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${now.toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`Saved ${file}`);

  if (options.updateTable) {
    updateMailTest(
      { result, date, checks, entries: zip.entries, sameAccount },
      { data: join(root, "site", "data", "mail-test.json"), page: join(root, "site", "pages", "mail-test.html") }
    );
    console.log("Updated site/data/mail-test.json and the page date (rebuild the site to see it).");
  }
  process.exitCode = result === "ok" ? 0 : 1;
}

/** True when node was started with this file, by its own path or through a symbolic link. */
function startedAsScript() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false; // imported where node has no script file (-e, the REPL)
  }
}

if (startedAsScript()) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
