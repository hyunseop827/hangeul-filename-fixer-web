// The parts of scripts/mail-roundtrip.mjs that need no network: the ZIP it sends, the message it builds, how it reads
// a received message and judges it, and that a run without --send touches no network at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  attachmentName,
  attachments,
  buildMessage,
  checkReceived,
  decodeBody,
  header,
  parseHeaderValue,
  parseMime,
  sampleZip,
  updateMailTest
} from "../scripts/mail-roundtrip.mjs";
import { inspectZip } from "../scripts/zip-inspect.mjs";
import { createZip } from "../src/lib/zip-write.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const failed = (checks) => checks.filter((check) => !check.ok).map((check) => check.id);

describe("the ZIP that is sent", () => {
  test("is the site's output for Mac-style names and passes zip-inspect", async () => {
    const zip = await sampleZip();
    assert.deepEqual(inspectZip(zip.bytes).errors, []);
    assert.deepEqual(zip.entries, ["과제/", "과제/1주차/", "과제/1주차/보고서.hwp", "홍길동_레포트_진짜최종.hwp", "보고서_ 최종_.pdf", "_CON.txt", "사진.jpg"]);
  });
});

describe("the message", () => {
  test("names the attachment fixed-files.zip in plain ASCII and carries the bytes unchanged", async () => {
    const { bytes } = await sampleZip();
    const message = buildMessage({ to: "me@example.test", subject: "[hff-roundtrip] test", text: "본문", attachment: bytes });
    assert.ok([...message].every((byte) => byte < 0x80), "the whole message is ASCII");

    const found = attachments(parseMime(message));
    assert.equal(found.length, 1);
    assert.deepEqual(parseHeaderValue(header(found[0], "content-disposition") ?? "").params.filename, { raw: attachmentName, decoded: attachmentName, encoding: "none" });
    assert.deepEqual(new Uint8Array(decodeBody(found[0])), bytes);
  });
});

describe("reading a received message", () => {
  test("header parameters: quoted, RFC 2231 in pieces, RFC 2047", () => {
    assert.deepEqual(parseHeaderValue('attachment; filename="a \\"b\\".zip"').params.filename, { raw: 'a "b".zip', decoded: 'a "b".zip', encoding: "none" });
    assert.deepEqual(parseHeaderValue("attachment; filename*=UTF-8''%ED%95%9C%EA%B8%80.zip").params.filename, {
      raw: "UTF-8''%ED%95%9C%EA%B8%80.zip",
      decoded: "한글.zip",
      encoding: "rfc2231"
    });
    assert.equal(parseHeaderValue("attachment; filename*0*=utf-8''%ED%95%9C; filename*1*=%EA%B8%80.zip").params.filename.decoded, "한글.zip");
    assert.deepEqual(parseHeaderValue('application/zip; name="=?UTF-8?B?7ZWc6riALnppcA==?="').params.name, {
      raw: "=?UTF-8?B?7ZWc6riALnppcA==?=",
      decoded: "한글.zip",
      encoding: "rfc2047"
    });
    assert.equal(parseHeaderValue('multipart/mixed; boundary="x;y"').params.boundary.decoded, "x;y");
  });

  test("Gmail-style raw text: folded headers and LF line ends", async () => {
    const { bytes } = await sampleZip();
    const crlf = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: bytes, boundary: "b1" }).toString("latin1");
    const folded = crlf.replace('Content-Disposition: attachment; filename="fixed-files.zip"', 'Content-Disposition: attachment;\r\n\tfilename="fixed-files.zip"').replaceAll("\r\n", "\n");
    const checks = checkReceived({ sent: bytes, entries: (await sampleZip()).entries, raw: Buffer.from(folded, "latin1") });
    assert.deepEqual(failed(checks), []);
  });

  test("a perfect round trip passes every check", async () => {
    const zip = await sampleZip();
    const raw = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: zip.bytes });
    const checks = checkReceived({ sent: zip.bytes, entries: zip.entries, raw, gmailFilename: attachmentName, downloaded: zip.bytes });
    assert.deepEqual(failed(checks), []);
    assert.deepEqual(
      checks.map((check) => check.id),
      ["one-attachment", "disposition-filename", "content-type-name", "gmail-filename", "mime-bytes", "download-bytes", "zip-inspect", "zip-entries"]
    );
  });

  test("an encoded or changed name, changed bytes, or an NFD entry fail", async () => {
    const zip = await sampleZip();
    const base = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: zip.bytes }).toString("latin1");
    const judge = (raw, extra = {}) => failed(checkReceived({ sent: zip.bytes, entries: zip.entries, raw: Buffer.from(raw, "latin1"), ...extra }));

    // The name rewritten with RFC 2231 or RFC 2047, as a mail service might when the name is not ASCII.
    assert.deepEqual(judge(base.replace('filename="fixed-files.zip"', "filename*=UTF-8''fixed-files.zip")), ["disposition-filename"]);
    assert.deepEqual(judge(base.replace('name="fixed-files.zip"', 'name="=?UTF-8?B?Zml4ZWQtZmlsZXMuemlw?="')), ["content-type-name"]);
    assert.deepEqual(judge(base.replace('filename="fixed-files.zip"', 'filename="fixed-files (1).zip"')), ["disposition-filename"]);
    assert.deepEqual(judge(base, { gmailFilename: "fixed-files (1).zip" }), ["gmail-filename"]);

    // A downloaded file that is not the one sent, or a ZIP whose names are NFD.
    const other = new Uint8Array(zip.bytes);
    other[other.length - 1] ^= 1;
    assert.ok(judge(base, { downloaded: other }).includes("download-bytes"));
    const nfd = new Uint8Array(await (await createZip([{ name: "한글.txt".normalize("NFD"), blob: new Blob(["x"]), lastModified: 0 }])).arrayBuffer());
    const nfdMessage = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: nfd }).toString("latin1");
    assert.deepEqual(judge(nfdMessage, { downloaded: nfd }), ["mime-bytes", "download-bytes", "zip-inspect", "zip-entries"]);

    assert.deepEqual(judge(base.replace(/Content-Disposition[^\r\n]*\r\n/, "").replace(/; name="fixed-files.zip"/, "")), ["one-attachment"]);
  });
});

describe("updating the /mail-test/ table", () => {
  test("writes the script's row and the date", () => {
    const folder = mkdtempSync(join(tmpdir(), "hff-mail-table-"));
    try {
      const file = join(folder, "mail-test.json");
      copyFileSync(join(root, "site", "data", "mail-test.json"), file);
      const checks = [{ id: "zip-inspect", ok: true, detail: "" }];
      updateMailTest({ result: "ok", date: "2026-10-20", checks, entries: ["a.txt"] }, file);
      const data = JSON.parse(readFileSync(file, "utf8"));
      const row = data.rows.find((candidate) => candidate.browser === "Gmail API (스크립트)");
      assert.equal(data.updated, "2026-10-20");
      assert.equal(row.result, "ok");
      assert.equal(row.evidence, "script");
      assert.equal(row.checked, "2026-10-20, 메일 왕복 스크립트");
      assert.match(row.note, /안의 이름 1개가 모두 완성형/);

      updateMailTest({ result: "broken", date: "2026-10-21", checks: [{ id: "disposition-filename", ok: false, detail: "" }], entries: [] }, file);
      const again = JSON.parse(readFileSync(file, "utf8"));
      assert.equal(again.rows.filter((candidate) => candidate.browser === "Gmail API (스크립트)").length, 1);
      assert.equal(again.rows.find((candidate) => candidate.browser === "Gmail API (스크립트)").note, "실패한 검사: disposition-filename");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("running the script", () => {
  // fetch is replaced by one that fails the run, so a dry run that reached the network would show.
  const noNetwork = "data:text/javascript,globalThis.fetch=()=>{throw new Error('network used')}";

  test("without --send it is a dry run: nothing sent, no network", () => {
    const run = spawnSync(process.execPath, ["--import", noNetwork, "scripts/mail-roundtrip.mjs"], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /시험 실행이라 메일을 보내지 않았습니다/);
    assert.match(run.stdout, /Content-Disposition: attachment; filename="fixed-files.zip"/);
    assert.doesNotMatch(run.stdout + run.stderr, /network used/);
  });

  test("a ZIP that fails zip-inspect is refused before anything is sent", () => {
    const folder = mkdtempSync(join(tmpdir(), "hff-mail-zip-"));
    try {
      const bad = join(folder, "bad.zip");
      copyFileSync(join(root, "package.json"), bad);
      const run = spawnSync(process.execPath, ["--import", noNetwork, "scripts/mail-roundtrip.mjs", "--send", "--zip", bad], { cwd: root, encoding: "utf8" });
      assert.equal(run.status, 2);
      assert.match(run.stderr, /fails zip-inspect before sending/);
      assert.doesNotMatch(run.stderr, /network used/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("an unknown option stops the script", () => {
    const run = spawnSync(process.execPath, ["scripts/mail-roundtrip.mjs", "--sned"], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /unknown option --sned/);
  });
});
