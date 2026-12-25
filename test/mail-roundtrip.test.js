// The parts of scripts/mail-roundtrip.mjs that need no network: the ZIP it sends, the message it builds, how it reads
// a received message and judges it, and that a run without --send touches no network at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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
  koreanDate,
  parseArgs,
  parseHeaderValue,
  parseMime,
  sampleZip,
  updateMailTest
} from "../scripts/mail-roundtrip.mjs";
import { inspectZip } from "../scripts/zip-inspect.mjs";
import { createZip } from "../src/lib/zip-write.js";
import { withTemporaryFolder } from "./support.js";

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
    assert.deepEqual(parseHeaderValue(header(found[0], "content-disposition") ?? "").params.filename, { raw: attachmentName, decoded: attachmentName, encoding: "none", conflict: false });
    assert.deepEqual(new Uint8Array(decodeBody(found[0])), bytes);
  });
});

describe("reading a received message", () => {
  test("header parameters: quoted, RFC 2231 in pieces, RFC 2047", () => {
    assert.deepEqual(parseHeaderValue('attachment; filename="a \\"b\\".zip"').params.filename, { raw: 'a "b".zip', decoded: 'a "b".zip', encoding: "none", conflict: false });
    assert.deepEqual(parseHeaderValue("attachment; filename*=UTF-8''%ED%95%9C%EA%B8%80.zip").params.filename, {
      raw: "UTF-8''%ED%95%9C%EA%B8%80.zip",
      decoded: "한글.zip",
      encoding: "rfc2231",
      conflict: false
    });
    assert.equal(parseHeaderValue("attachment; filename*0*=utf-8''%ED%95%9C; filename*1*=%EA%B8%80.zip").params.filename.decoded, "한글.zip");
    assert.deepEqual(parseHeaderValue('application/zip; name="=?UTF-8?B?7ZWc6riALnppcA==?="').params.name, {
      raw: "=?UTF-8?B?7ZWc6riALnppcA==?=",
      decoded: "한글.zip",
      encoding: "rfc2047",
      conflict: false
    });
    // Unencoded pieces are still RFC 2231; a parameter given twice is marked; an unknown charset does not throw.
    assert.equal(parseHeaderValue('attachment; filename*0="fixed-"; filename*1="files.zip"').params.filename.encoding, "rfc2231");
    assert.equal(parseHeaderValue("attachment; filename=\"fixed-files.zip\"; filename*=UTF-8''fixed-files.zip").params.filename.conflict, true);
    assert.equal(parseHeaderValue("attachment; filename*=x-no-such-charset''%41").params.filename.decoded, "x-no-such-charset''%41");
    assert.equal(parseHeaderValue('multipart/mixed; boundary="x;y"').params.boundary.decoded, "x;y");
  });

  test("Gmail-style raw text: folded headers and LF line ends", async () => {
    const { bytes } = await sampleZip();
    const crlf = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: bytes, boundary: "b1" }).toString("latin1");
    const folded = crlf.replace('Content-Disposition: attachment; filename="fixed-files.zip"', 'Content-Disposition: attachment;\r\n\tfilename="fixed-files.zip"').replaceAll("\r\n", "\n");
    const checks = checkReceived({ sent: bytes, entries: (await sampleZip()).entries, raw: Buffer.from(folded, "latin1"), gmailFilename: attachmentName, downloaded: bytes });
    assert.deepEqual(failed(checks), []);
  });

  test("a perfect round trip passes every check", async () => {
    const zip = await sampleZip();
    const raw = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: zip.bytes });
    const checks = checkReceived({ sent: zip.bytes, entries: zip.entries, raw, gmailFilename: attachmentName, downloaded: zip.bytes });
    assert.deepEqual(failed(checks), []);
    assert.deepEqual(
      checks.map((check) => check.id),
      ["one-attachment", "headers-once", "disposition-filename", "content-type-name", "gmail-filename", "mime-bytes", "download-bytes", "zip-inspect", "zip-entries"]
    );
  });

  test("an encoded or changed name, changed bytes, or an NFD entry fail", async () => {
    const zip = await sampleZip();
    const base = buildMessage({ to: "me@example.test", subject: "s", text: "t", attachment: zip.bytes }).toString("latin1");
    const judge = (raw, extra = {}) =>
      failed(checkReceived({ sent: zip.bytes, entries: zip.entries, raw: Buffer.from(raw, "latin1"), gmailFilename: attachmentName, downloaded: zip.bytes, ...extra }));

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

    // What the API could not give is a failure, not a check left out.
    assert.deepEqual(judge(base, { gmailFilename: undefined, downloaded: undefined }), ["gmail-filename", "download-bytes"]);
    // A second, encoded Content-Disposition, or a plain name next to an encoded one.
    assert.deepEqual(
      judge(base.replace('Content-Disposition: attachment; filename="fixed-files.zip"', "Content-Disposition: attachment; filename=\"fixed-files.zip\"\r\nContent-Disposition: attachment; filename*=UTF-8''x.zip")),
      ["headers-once"]
    );
    assert.deepEqual(judge(base.replace('filename="fixed-files.zip"', "filename=\"fixed-files.zip\"; filename*=UTF-8''fixed-files.zip")), ["disposition-filename"]);
    assert.deepEqual(judge(base.replace('filename="fixed-files.zip"', 'filename*0="fixed-"; filename*1="files.zip"')), ["disposition-filename"]);
    // A message cut off before its closing delimiter still has its attachment.
    assert.deepEqual(judge(base.replace(/\r\n--hff-[0-9a-f]+--\r\n$/, "\r\n")), []);
  });
});

describe("updating the /mail-test/ table", () => {
  test("writes the row for that kind of run, and the page date", async () => {
    await withTemporaryFolder((folder) => {
      const files = { data: join(folder, "mail-test.json"), page: join(folder, "mail-test.html") };
      copyFileSync(join(root, "site", "data", "mail-test.json"), files.data);
      copyFileSync(join(root, "site", "pages", "mail-test.html"), files.page);
      // A same-account row sent some other way through the API, which the script takes over.
      const start = JSON.parse(readFileSync(files.data, "utf8"));
      const sameRow = start.rows.find((candidate) => candidate.browser.startsWith("Gmail API") && candidate.service === "Gmail (같은 계정으로)");
      sameRow.browser = "Gmail API (연동 앱)";
      writeFileSync(files.data, JSON.stringify(start));
      const scriptRows = (data) => data.rows.filter((candidate) => candidate.browser.startsWith("Gmail API"));
      const before = scriptRows(start).length;

      updateMailTest({ result: "ok", date: "2026-10-20", checks: [{ id: "zip-inspect", ok: true, detail: "" }], entries: ["a.txt"], sameAccount: false }, files);
      const data = JSON.parse(readFileSync(files.data, "utf8"));
      const row = scriptRows(data).find((candidate) => candidate.service === "Gmail (다른 계정으로)");
      assert.equal(data.updated, "2026-10-20");
      assert.equal(row.result, "ok");
      assert.equal(row.evidence, "script");
      assert.equal(row.checked, "2026-10-20");
      assert.match(row.note, /^다른 계정이 받은 메일 원본 기준: .*안의 이름 1개가 모두 완성형$/);
      assert.match(readFileSync(files.page, "utf8"), /"updated": "2026-10-20"/);

      updateMailTest({ result: "failed", date: "2026-10-21", checks: [{ id: "disposition-filename", ok: false, detail: "" }], entries: [], sameAccount: true }, files);
      const again = JSON.parse(readFileSync(files.data, "utf8"));
      assert.equal(scriptRows(again).length, before, "rows are updated, not added");
      assert.equal(again.rows.length, start.rows.length, "no row is added");
      assert.ok(scriptRows(again).every((candidate) => candidate.browser === "Gmail API (스크립트)"), "a row the script wrote has its label");
      assert.equal(
        scriptRows(again).find((candidate) => candidate.service === "Gmail (같은 계정으로)").note,
        "Gmail에 저장된 메일 원본 기준(보낸 메일과 같은 메시지일 수 있음), 통과하지 못한 검사: Content-Disposition의 파일 이름"
      );
    });
  });

  test("the date is Korea's", () => {
    assert.equal(koreanDate(new Date("2026-10-19T16:30:00Z")), "2026-10-20");
    assert.equal(koreanDate(new Date("2026-10-19T14:59:00Z")), "2026-10-19");
  });
});

describe("running the script", () => {
  // fetch is replaced by one that fails the run, so a dry run that reached the network would show.
  const noNetwork = "data:text/javascript,globalThis.fetch=()=>{throw new Error('network used')}";
  /** @param {string[]} options */
  const runScript = (...options) => spawnSync(process.execPath, ["--import", noNetwork, "scripts/mail-roundtrip.mjs", ...options], { cwd: root, encoding: "utf8" });

  test("without --send it is a dry run: nothing sent, no network", () => {
    const run = runScript();
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /시험 실행이라 메일을 보내지 않았습니다/);
    assert.match(run.stdout, /Content-Disposition: attachment; filename="fixed-files.zip"/);
    assert.doesNotMatch(run.stdout + run.stderr, /network used/);
  });

  test("a ZIP that fails zip-inspect is refused before anything is sent", async () => {
    await withTemporaryFolder((folder) => {
      const bad = join(folder, "bad.zip");
      copyFileSync(join(root, "package.json"), bad);
      const run = runScript("--send", "--zip", bad);
      assert.equal(run.status, 2);
      assert.match(run.stderr, /fails zip-inspect before sending/);
      assert.doesNotMatch(run.stderr, /network used/);
    });
  });

  test("options are checked before anything else happens", () => {
    assert.throws(() => parseArgs(["--timeout", "abc"]), /above 0/);
    assert.throws(() => parseArgs(["--timeout", "0"]), /above 0/);
    assert.throws(() => parseArgs(["--timeout"]), /needs a value/);
    assert.throws(() => parseArgs(["--zip", "--send"]), /needs a value/);
    assert.throws(() => parseArgs(["--to", "not-an-address"]), /email address/);
    assert.equal(parseArgs(["--send", "--to", "other@example.com", "--timeout", "30"]).timeout, 30);
    assert.equal(parseArgs([]).send, false);
  });

  test("an unknown option stops the script", () => {
    const run = runScript("--sned");
    assert.equal(run.status, 2);
    assert.match(run.stderr, /unknown option --sned/);
  });

  test("started through a symbolic link it runs as when started by its own path", async () => {
    await withTemporaryFolder((folder) => {
      const link = join(folder, "mail.mjs");
      symlinkSync(join(root, "scripts", "mail-roundtrip.mjs"), link);
      const direct = runScript("--sned");
      const linked = spawnSync(process.execPath, ["--import", noNetwork, link, "--sned"], { cwd: root, encoding: "utf8" });
      assert.deepEqual([linked.status, linked.stdout, linked.stderr], [2, direct.stdout, direct.stderr]);
    });
  });
});
