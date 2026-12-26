// Regression tests for what the reviews found (the first: correctness, Windows, macOS). Each test names its finding.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync, crc32 as zlibCrc32 } from "node:zlib";
import { inspectZip } from "../scripts/zip-inspect.mjs";
import { captureDrop, combineSources, sourcesFromInput } from "../src/app/collect.js";
import { decodeCp949, encodeCp949, replaceNonCp949 } from "../src/lib/cp949.js";
import { comparisonKey, makePlan, windowsFolderPathWarningLength, windowsPathWarningLength } from "../src/lib/plan.js";
import { decodeCp437, decodeEntryPath, repairGarbledName } from "../src/lib/zip-names.js";
import { readZip } from "../src/lib/zip-read.js";
import { createZip } from "../src/lib/zip-write.js";
import { buildRawZip, unicodePathExtra } from "./rawzip.js";
import { decomposed, withTemporaryFolder } from "./support.js";
import { hasCommand } from "./tools.js";

const utf8 = (text) => new TextEncoder().encode(text);
const cp949 = (text) => /** @type {Uint8Array} */ (encodeCp949(text));
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const pathsOf = (items) => items.map((item) => item.path.join("/") + (item.isDirectory ? "/" : ""));
const dosHost = 20;
const unixHost = (3 << 8) | 30;
const unixFile = (mode) => (mode * 0x10000) >>> 0;

describe("CP949 names that are also valid UTF-8 (correctness 1 and 6)", () => {
  test("an Explorer-made archive: 캡처, 책, 체크 are read as CP949, and one folder stays one folder", async () => {
    const archive = buildRawZip([
      { name: cp949("캡처/"), versionMadeBy: dosHost, externalAttributes: 0x10 },
      { name: cp949("캡처/화면.png"), versionMadeBy: dosHost, data: utf8("png") },
      { name: cp949("책.pdf"), versionMadeBy: dosHost },
      { name: cp949("체크 2024.xlsx"), versionMadeBy: dosHost }
    ]);
    const items = await readZip(new Blob([archive]));
    assert.deepEqual(pathsOf(items), ["캡처/", "캡처/화면.png", "책.pdf", "체크 2024.xlsx"]);
    assert.deepEqual(makePlan(items).entries.map((entry) => entry.name), ["캡처/", "캡처/화면.png", "책.pdf", "체크 2024.xlsx"]);
  });

  test("one name that can only be CP949 settles the archive, whatever system made it", async () => {
    const archive = buildRawZip([
      { name: cp949("캡처.PNG"), versionMadeBy: unixHost },
      { name: cp949("과제.hwp"), versionMadeBy: unixHost }
    ]);
    assert.deepEqual(pathsOf(await readZip(new Blob([archive]))), ["캡처.PNG", "과제.hwp"]);
  });

  test("a Mac-made archive: unflagged UTF-8 symbols stay UTF-8", async () => {
    const archive = buildRawZip([
      { name: utf8("© 2024.pdf"), versionMadeBy: unixHost },
      { name: utf8("±5°C.txt"), versionMadeBy: unixHost }
    ]);
    assert.deepEqual(pathsOf(await readZip(new Blob([archive]))), ["© 2024.pdf", "±5°C.txt"]);
  });

  test("without any clue, a letter in a word reads as UTF-8 and a lone run as CP949", () => {
    assert.equal(decodeEntryPath(utf8("café.txt"), 0, new Uint8Array(0)).path[0], "café.txt");
    assert.equal(decodeEntryPath(cp949("캡처.PNG"), 0, new Uint8Array(0)).path[0], "캡처.PNG");
  });
});

describe("garbled names (correctness 4)", () => {
  test("accented Latin names declared as UTF-8 are not turned into Hangul", () => {
    for (const name of ["INFORMAÇÃO.pdf", "AÇÕES.xlsx", "ÄÖ.txt", "Ångström.pdf", "ÉCOLE.doc", "Ça va.txt"]) {
      assert.equal(repairGarbledName(name), null, name);
      assert.equal(decodeEntryPath(utf8(name), 0x800, new Uint8Array(0)).path[0], name, name);
    }
  });

  test("CP949 read as Latin-1 is still put back", () => {
    const bytes = cp949("과제 보고서.hwp");
    const latin1 = String.fromCharCode(...bytes);
    assert.equal(latin1, "°úÁ¦ º¸°í¼\u00ad.hwp");
    assert.deepEqual(repairGarbledName(latin1), { name: "과제 보고서.hwp", how: "latin1-cp949" });
  });

  test("UTF-8 read as CP949 (what Korean Windows shows for a Mac ZIP) is put back", () => {
    // Most UTF-8 Korean is not valid CP949 throughout (Windows shows "?" for the rest, which cannot be undone), so take
    // a syllable whose UTF-8 bytes are.
    // A syllable is three UTF-8 bytes, so it takes two syllables to end on a whole CP949 code.
    const syllables = Array.from({ length: 11172 }, (_, index) => String.fromCharCode(0xac00 + index));
    const starts = syllables.filter((syllable) => decodeCp949(utf8(syllable).subarray(0, 2)) !== null);
    const ends = syllables.filter((syllable) => decodeCp949(utf8(syllable).subarray(1, 3)) !== null);
    let found = null;
    for (const first of starts) {
      const second = ends.find((candidate) => decodeCp949(Uint8Array.of(utf8(first)[2], utf8(candidate)[0])) !== null);
      if (second) {
        const original = `${first}${second}.txt`;
        found = { original, garbled: /** @type {string} */ (decodeCp949(utf8(original))) };
        break;
      }
    }
    assert.ok(found, "some syllable's UTF-8 bytes are valid CP949");
    assert.deepEqual(repairGarbledName(found.garbled), { name: found.original, how: "cp949-utf8" });
    assert.equal(repairGarbledName("한글 보고서.hwp"), null, "real Korean names stay");
  });
});

describe("ZIP reading edge cases (correctness 2, 3, 5, 7; macOS 1, 3, 7)", () => {
  test("a folder written deflated (as Java does) comes out stored", async () => {
    const archive = buildRawZip([
      { name: utf8("dir/"), method: 8, data: Uint8Array.of(0x03, 0x00), crc: 0, uncompressedSize: 0 },
      {
        name: utf8("dir/a.txt"),
        method: 8,
        data: new Uint8Array(deflateRawSync(Buffer.from("hello hello hello"))),
        crc: zlibCrc32(Buffer.from("hello hello hello")) >>> 0,
        uncompressedSize: 17
      }
    ]);
    const result = inspectZip(await bytesOf(await createZip(makePlan(await readZip(new Blob([archive]))).entries)));
    assert.deepEqual(result.errors, []);
    assert.equal(result.entries[0].method, 0);
    assert.equal(Buffer.from(result.entries[1].data).toString(), "hello hello hello");
  });

  test("an encrypted flag on a folder entry does not drop what is inside", async () => {
    const archive = buildRawZip([
      { name: utf8("자료/"), flags: 1 | 0x800 },
      { name: utf8("자료/a.txt"), flags: 0x800, data: utf8("a") },
      { name: utf8("자료/b.txt"), flags: 0x800, data: utf8("b") }
    ]);
    const plan = makePlan(await readZip(new Blob([archive])));
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["자료/", "자료/a.txt", "자료/b.txt"]);
    // The archive is written too (a folder with the flag used to stop the writer).
    const result = inspectZip(await bytesOf(await createZip(plan.entries)));
    assert.deepEqual(result.errors, []);
    assert.equal(result.entries[0].flags & 1, 0);
    assert.deepEqual(inspectZip(await bytesOf(await createZip(plan.entries, { encoding: "cp949" })), { encoding: "cp949" }).errors, []);
  });

  test("ZIP64 with data in front of the archive", async () => {
    const zip64 = await bytesOf(await createZip([{ name: "a.txt", blob: new Blob(["a"]), lastModified: 0 }], { zip64: "always" }));
    const prefixed = new Uint8Array([...new Uint8Array(300).fill(7), ...zip64]);
    const items = await readZip(new Blob([prefixed]));
    assert.deepEqual(items.map((item) => [item.path, item.error]), [[["a.txt"], null]]);
    const result = inspectZip(await bytesOf(await createZip(makePlan(items).entries)));
    assert.equal(Buffer.from(result.entries[0].data).toString(), "a");
  });

  test("ZIP64 with the longest possible archive comment", async () => {
    const zip64 = await bytesOf(await createZip([{ name: "a.txt", blob: new Blob(["a"]), lastModified: 0 }], { zip64: "always" }));
    const withComment = new Uint8Array(zip64.length + 0xffff);
    withComment.set(zip64);
    withComment.fill(0x41, zip64.length);
    new DataView(withComment.buffer).setUint16(zip64.length - 2, 0xffff, true);
    assert.deepEqual(pathsOf(await readZip(new Blob([withComment]))), ["a.txt"]);
  });

  test("a backslash in a Mac name is a character; in a Windows archive it separates folders", async () => {
    const mac = buildRawZip([{ name: utf8("back\\slash.txt"), versionMadeBy: unixHost, data: utf8("x") }]);
    const macItems = await readZip(new Blob([mac]));
    assert.deepEqual(macItems.map((item) => item.path), [["back\\slash.txt"]]);
    assert.deepEqual(makePlan(macItems).entries.map((entry) => entry.name), ["back_slash.txt"]);

    const windows = buildRawZip([{ name: cp949("과제\\보고서.hwp"), versionMadeBy: dosHost }]);
    assert.deepEqual((await readZip(new Blob([windows]))).map((item) => item.path), [["과제", "보고서.hwp"]]);
  });

  test("symbolic links from a Mac archive are left out and shown", async () => {
    const archive = buildRawZip([
      { name: utf8("a:b.txt"), versionMadeBy: unixHost, externalAttributes: unixFile(0o100644), data: utf8("a") },
      { name: utf8("link"), versionMadeBy: unixHost, externalAttributes: unixFile(0o120755), data: utf8("a:b.txt") }
    ]);
    const items = await readZip(new Blob([archive]));
    assert.deepEqual(items.map((item) => item.isSymlink), [false, true]);
    const plan = makePlan(items);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["a_b.txt"]);
    assert.deepEqual(plan.rows[1].excluded, { code: "symlink" });
  });

  test("ditto's 0x5855 time field is read", async () => {
    const field = Buffer.alloc(12);
    field.writeUInt16LE(0x5855, 0);
    field.writeUInt16LE(8, 2);
    field.writeUInt32LE(1_600_000_000, 4); // access time
    field.writeUInt32LE(1_650_000_000, 8); // modification time
    const archive = buildRawZip([{ name: utf8("a.txt"), versionMadeBy: unixHost, extra: new Uint8Array(field) }]);
    assert.equal((await readZip(new Blob([archive])))[0].lastModified, 1_650_000_000_000);
  });

  test("a real macOS symlink and executable through ditto", { skip: !hasCommand("ditto") && "ditto missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const source = join(folder, "src");
      mkdirSync(source);
      writeFileSync(join(source, "a:b.txt"), "a");
      writeFileSync(join(source, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
      symlinkSync("a:b.txt", join(source, "link"));
      execFileSync("ditto", ["-c", "-k", "--keepParent", source, join(folder, "mac.zip")]);

      const items = await readZip(new Blob([readFileSync(join(folder, "mac.zip"))]));
      const plan = makePlan(items);
      assert.deepEqual(plan.entries.map((entry) => entry.name).sort(), ["src/", "src/a_b.txt", "src/run.sh"]);
      assert.ok(plan.rows.some((row) => row.originalName === "link" && row.excluded?.code === "symlink"));
      const run = inspectZip(await bytesOf(await createZip(plan.entries))).entries.find((entry) => entry.name === "src/run.sh");
      assert.equal((run?.externalAttributes ?? 0) >>> 16 & 0o777, 0o755, "the executable bit of a copied entry stays");
    });
  });
});

describe("the planner (correctness 8, 9, 10; macOS 2, 4, 5; Windows 2, 5)", () => {
  const file = (path, extra = {}) => ({ path: path.split("/"), blob: new Blob(["x"]), lastModified: 1000, ...extra });

  test("a folder's time ignores files that are left out", () => {
    const plan = makePlan([file("a/x.txt", { lastModified: 1000 }), file("a/.DS_Store", { lastModified: 9000 }), file("a/__MACOSX/._x", { lastModified: 99999 })]);
    assert.equal(plan.entries[0].lastModified, 1000);
  });

  test("NTFS's simple case mapping: ᾳ and ᾼ are one name", () => {
    assert.equal(comparisonKey("ᾳ.txt"), comparisonKey("ᾼ.txt"));
    assert.equal(comparisonKey("ᾀ"), comparisonKey("ᾈ"));
    assert.deepEqual(makePlan([file("ᾳ.txt"), file("ᾼ.txt")]).entries.map((entry) => entry.name), ["ᾳ.txt", "ᾼ (2).txt"]);
  });

  test("half a surrogate pair becomes U+FFFD, with a reason and a number when names meet", () => {
    const plan = makePlan([file("a\ud800.txt"), file("a\ud801.txt")]);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["a\ufffd.txt", "a\ufffd (2).txt"]);
    assert.deepEqual(plan.rows[0].reasons, [{ code: "invalid-unicode" }]);
    assert.deepEqual(plan.rows[1].reasons, [{ code: "invalid-unicode" }, { code: "collision", number: 2 }]);
  });

  test("names from a ZIP that change encoding are not shown as unchanged", async () => {
    const archive = buildRawZip([
      { name: utf8("완성형 이름.txt"), versionMadeBy: unixHost },
      { name: cp949("자료/보고서.hwp"), versionMadeBy: dosHost },
      { name: utf8("plain.txt"), versionMadeBy: unixHost },
      { name: utf8("flagged 한글.txt"), flags: 0x800 }
    ]);
    const plan = makePlan(await readZip(new Blob([archive])));
    const reasons = Object.fromEntries(plan.rows.map((row) => [row.fixedPath, row.reasons]));
    assert.deepEqual(reasons, {
      "완성형 이름.txt": [{ code: "encoding", from: "utf8" }],
      자료: [{ code: "encoding", from: "cp949" }],
      "자료/보고서.hwp": [{ code: "encoding", from: "cp949" }],
      "plain.txt": [],
      "flagged 한글.txt": []
    });
  });

  test("a repaired name says so", () => {
    const plan = makePlan([{ path: ["과제.hwp"], blob: new Blob([]), pathInfo: [{ encoding: "utf8-flag", repaired: "latin1-cp949" }] }]);
    assert.deepEqual(plan.rows[0].reasons, [{ code: "repaired" }]);
  });

  test('"._x" is left out only next to "x"; a "._" name of its own stays', () => {
    const plan = makePlan([file("._a.jpg"), file("a.jpg"), file("._real-user-file.txt"), file(`._${decomposed("사진")}`), file("사진")]);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["a.jpg", "._real-user-file.txt", "사진"]);
  });

  test("what a Mac leaves on USB drives is left out, Windows files stay", () => {
    const plan = makePlan([
      file(".Trashes/501/deleted.docx"),
      file(".Spotlight-V100/Store-V2/x"),
      file(".fseventsd/0000"),
      file(".TemporaryItems/x"),
      file(".DocumentRevisions-V100/x"),
      file(".localized"),
      file(".VolumeIcon.icns"),
      file(".apdisk"),
      file(".com.apple.timemachine.donotpresent"),
      file("Thumbs.db"),
      file("desktop.ini"),
      file("과제.hwp")
    ]);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["Thumbs.db", "desktop.ini", "과제.hwp"]);
    assert.deepEqual(plan.rows[0].excluded, { code: "mac-metadata", hidden: 2 });
  });

  test("path warnings leave room for the folder Windows unpacks into", () => {
    const deepFile = `${"가".repeat(80)}/${"나".repeat(81)}.txt`;
    const plan = makePlan([file(deepFile), file(`${"다".repeat(149)}/x.txt`)]);
    const rows = Object.fromEntries(plan.rows.map((row) => [row.fixedPath?.length, row.warnings.map((warning) => warning.code)]));
    assert.equal(windowsPathWarningLength, 160);
    assert.equal(windowsFolderPathWarningLength, 148);
    assert.deepEqual(rows[80], []);
    assert.deepEqual(rows[166], ["path-long"]);
    assert.deepEqual(rows[149], ["path-long"], "a folder warns earlier");
  });
});

describe("the CP949 archive says it was made on MS-DOS (Windows 1)", () => {
  test("new files and folders, and entries copied from a Mac ZIP", async () => {
    const mac = buildRawZip([
      { name: utf8("ro.txt"), versionMadeBy: unixHost, externalAttributes: unixFile(0o100444), data: utf8("r") },
      { name: utf8("rw.txt"), versionMadeBy: unixHost, externalAttributes: unixFile(0o100644), data: utf8("w") },
      { name: utf8("dir/"), versionMadeBy: unixHost, externalAttributes: unixFile(0o040755) }
    ]);
    const items = [...(await readZip(new Blob([mac]))), { path: ["새 파일.txt"], blob: new Blob(["n"]), lastModified: 0 }, { path: ["새 폴더"], isDirectory: true }];
    const plan = makePlan(items, { cp949: true, replaceNonCp949 });

    const result = inspectZip(await bytesOf(await createZip(/** @type {any[]} */ (plan.cp949Entries), { encoding: "cp949" })), { encoding: "cp949" });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(
      result.entries.map((entry) => [entry.name, entry.versionMadeBy >> 8, entry.externalAttributes]),
      [
        ["ro.txt", 0, 0x21],
        ["rw.txt", 0, 0x20],
        ["dir/", 0, 0x10],
        ["새 파일.txt", 0, 0x20],
        ["새 폴더/", 0, 0x10]
      ]
    );

    const utf8Result = inspectZip(await bytesOf(await createZip(plan.entries)));
    assert.deepEqual(utf8Result.errors, []);
    assert.equal(utf8Result.entries[3].versionMadeBy >> 8, 3, "the UTF-8 archive stays Unix-made");
  });

  test("the inspector refuses a Unix-made CP949 entry", () => {
    const archive = buildRawZip([{ name: cp949("한글.txt"), versionMadeBy: unixHost }]);
    assert.match(inspectZip(archive, { encoding: "cp949" }).errors.join("\n"), /made on MS-DOS/);
  });
});

describe("second review: the fixes themselves", () => {
  const ntfsHost = (11 << 8) | 20;

  test("one Mac-added file does not change how the Windows entries are read", async () => {
    // Made on Windows (all names valid in both encodings), then `zip -u` on a Mac added an NFD UTF-8 name.
    const archive = buildRawZip([
      { name: cp949("캡처.png"), versionMadeBy: dosHost },
      { name: cp949("책.pdf"), versionMadeBy: dosHost },
      { name: utf8(decomposed("메모.txt")), versionMadeBy: unixHost }
    ]);
    assert.deepEqual(pathsOf(await readZip(new Blob([archive]))), ["캡처.png", "책.pdf", decomposed("메모.txt")]);
  });

  test("host 11 is NTFS (Info-ZIP, 7-Zip): code page names, backslash folders, DOS attributes", async () => {
    const archive = buildRawZip([
      { name: cp949("e책.pdf"), versionMadeBy: ntfsHost, externalAttributes: 0x21 },
      { name: cp949("과제\\보고서.hwp"), versionMadeBy: ntfsHost, externalAttributes: 0x22 }
    ]);
    const items = await readZip(new Blob([archive]));
    assert.deepEqual(items.map((item) => item.path), [["e책.pdf"], ["과제", "보고서.hwp"]]);

    const plan = makePlan(items, { cp949: true, replaceNonCp949 });
    const result = inspectZip(await bytesOf(await createZip(/** @type {any[]} */ (plan.cp949Entries), { encoding: "cp949" })), { encoding: "cp949" });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.entries.map((entry) => [entry.name, entry.externalAttributes]), [
      ["e책.pdf", 0x21],
      ["과제/", 0x10],
      ["과제/보고서.hwp", 0x22]
    ]);
  });

  test("reasons belong to each name, not to the whole path", async () => {
    const archive = buildRawZip([
      { name: cp949("docs/캡처.png"), versionMadeBy: dosHost },
      { name: cp949("자료/readme.txt"), versionMadeBy: dosHost }
    ]);
    const reasons = Object.fromEntries(makePlan(await readZip(new Blob([archive]))).rows.map((row) => [row.fixedPath, row.reasons.map((reason) => reason.code)]));
    assert.deepEqual(reasons, { docs: [], "docs/캡처.png": ["encoding"], 자료: ["encoding"], "자료/readme.txt": [] });
  });

  test("a folder named by entries read in two encodings reports the change in either order", async () => {
    const flagged = { name: utf8("자료/a.txt"), flags: 0x800, versionMadeBy: unixHost };
    const legacy = { name: cp949("자료/b.txt"), versionMadeBy: dosHost };
    for (const entries of [[flagged, legacy], [legacy, flagged]]) {
      const rows = makePlan(await readZip(new Blob([buildRawZip(entries)]))).rows;
      assert.deepEqual(rows.find((row) => row.fixedPath === "자료")?.reasons, [{ code: "encoding", from: "cp949" }]);
    }
  });

  test("a garbled file inside a correctly named Korean folder is put back", async () => {
    const garbled = String.fromCharCode(...cp949("과제 보고서.hwp"));
    const archive = buildRawZip([{ name: utf8(`자료/${garbled}`), flags: 0x800 }]);
    const items = await readZip(new Blob([archive]));
    assert.deepEqual(items[0].path, ["자료", "과제 보고서.hwp"]);
    assert.deepEqual(items[0].pathInfo, [
      { encoding: "utf8-flag", repaired: null },
      { encoding: "utf8-flag", repaired: "latin1-cp949" }
    ]);
    const rows = makePlan(items).rows;
    assert.deepEqual(rows.map((row) => row.reasons), [[], [{ code: "repaired" }]]);
  });

  test("ZIP64 whose end record carries extensible data, with data in front of the archive", async () => {
    const zip64 = await bytesOf(await createZip([{ name: "a.txt", blob: new Blob(["a"]), lastModified: 0 }], { zip64: "always" }));
    const locator = zip64.length - 22 - 20;
    const record = locator - 56;
    const extended = new Uint8Array([...zip64.subarray(0, locator), ...new Uint8Array(16).fill(9), ...zip64.subarray(locator)]);
    const view = new DataView(extended.buffer);
    view.setUint32(record + 4, 44 + 16, true);
    view.setUint32(record + 8, 0, true);
    assert.deepEqual(pathsOf(await readZip(new Blob([extended]))), ["a.txt"]);
    const prefixed = new Uint8Array([...new Uint8Array(300).fill(7), ...extended]);
    assert.deepEqual(pathsOf(await readZip(new Blob([prefixed]))), ["a.txt"]);
  });
});

describe("third review: repairs on whole paths, unknown systems, ZIP64 fallbacks", () => {
  const words = ["과제", "캡처", "책", "보고서", "사진", "자료", "회의록", "최종", "진짜최종", "이력서", "포트폴리오", "졸업작품", "발표", "첨부", "견적서", "계약서", "숙제", "체크리스트", "화면", "영수증"];
  const paths = words.flatMap((folder) => words.map((word) => `${folder}/${word}.hwp`));
  const repairedShare = (garble) => {
    const garbled = paths.map((path) => [path, garble(path)]).filter(([, text]) => text !== null);
    const ok = garbled.filter(([path, text]) => decodeEntryPath(utf8(text), 0x800, new Uint8Array(0)).path.join("/") === path).length;
    return { ok, total: garbled.length };
  };

  test("a path garbled as a whole is repaired as a whole", () => {
    // Both segments of 과제/캡처.png read as CP437 used to be repaired; per segment, 캡처 alone could not show it.
    assert.deepEqual(decodeEntryPath(utf8(decodeCp437(cp949("과제/캡처.png"))), 0x800, new Uint8Array(0)).path, ["과제", "캡처.png"]);
  });

  test("repair rates over 400 everyday paths", () => {
    const latin1 = (bytes) => String.fromCharCode(...bytes);
    // UTF-8 misread as CP437 or Latin-1 always comes back.
    assert.deepEqual(repairedShare((path) => decodeCp437(utf8(path))), { ok: 400, total: 400 });
    assert.deepEqual(repairedShare((path) => latin1(utf8(path))), { ok: 400, total: 400 });
    // UTF-8 misread as CP949: when every byte pair was a code (otherwise Windows showed "?" and nothing can be done).
    const cp949Garbled = repairedShare((path) => decodeCp949(utf8(path)));
    assert.equal(cp949Garbled.ok, cp949Garbled.total);
    // CP949 misread as CP437 or Latin-1: all but paths made only of syllables from the rows of ㅇ to ㅎ, which the
    // guard against false repairs of accented names cannot tell from Latin text ("캡처/책.hwp").
    for (const garble of [(path) => decodeCp437(cp949(path)), (path) => latin1(cp949(path))]) {
      const { ok, total } = repairedShare(garble);
      assert.equal(total, 400);
      assert.ok(ok >= 380, `${ok}/400`);
    }
  });

  test("a garbled name a Mac stored decomposed is repaired on the first pass, so re-zipping changes nothing", async () => {
    const garbled = String.fromCharCode(...cp949("과제.hwp")).normalize("NFD");
    const first = await readZip(new Blob([buildRawZip([{ name: utf8(garbled), flags: 0x800, data: utf8("x") }])]));
    assert.deepEqual(first[0].path, ["과제.hwp"]);
    const once = await bytesOf(await createZip(makePlan(first).entries));
    const twice = await bytesOf(await createZip(makePlan(await readZip(new Blob([once]))).entries));
    assert.deepEqual(twice, once);
  });

  test("an entry from a system with no usual encoding follows the rest of the archive", async () => {
    const archive = buildRawZip([
      { name: cp949("과제.hwp"), versionMadeBy: dosHost },
      { name: cp949("e책.pdf"), versionMadeBy: (7 << 8) | 20 }
    ]);
    assert.deepEqual(pathsOf(await readZip(new Blob([archive]))), ["과제.hwp", "e책.pdf"]);
  });

  test("ZIP64 with data in front: a long comment, and an end record with an unusual size field", async () => {
    const zip64 = await bytesOf(await createZip([{ name: "a.txt", blob: new Blob(["a"]), lastModified: 0 }], { zip64: "always" }));
    const withComment = new Uint8Array(300 + zip64.length + 65500);
    withComment.set(zip64, 300);
    withComment.fill(0x41, 300 + zip64.length);
    new DataView(withComment.buffer).setUint16(300 + zip64.length - 2, 65500, true);
    assert.deepEqual(pathsOf(await readZip(new Blob([withComment]))), ["a.txt"]);

    const oddSize = new Uint8Array([...new Uint8Array(300), ...zip64]);
    new DataView(oddSize.buffer).setUint32(300 + zip64.length - 22 - 20 - 56 + 4, 0, true);
    assert.deepEqual(pathsOf(await readZip(new Blob([oddSize]))), ["a.txt"]);
  });

  test("a Windows folder and the same folder added on a Mac in NFD are one folder", async () => {
    const archive = buildRawZip([
      { name: cp949("자료\\a.txt"), versionMadeBy: dosHost },
      { name: utf8(decomposed("자료/b.txt")), versionMadeBy: unixHost }
    ]);
    assert.deepEqual(makePlan(await readZip(new Blob([archive]))).entries.map((entry) => entry.name), ["자료/", "자료/a.txt", "자료/b.txt"]);
  });

  test("a name too long for a ZIP header is left out instead of failing the whole archive", async () => {
    const long = "a".repeat(65531);
    const plan = makePlan([
      { path: [`${long}.txt`], blob: new Blob(["1"]) },
      { path: [`${long.toUpperCase()}.txt`], blob: new Blob(["2"]) }
    ]);
    assert.deepEqual(plan.rows[1].excluded, { code: "too-long" });
    assert.deepEqual(inspectZip(await bytesOf(await createZip(plan.entries))).errors, []);
  });
});

describe("fourth review", () => {
  test("a correct Korean folder next to a garbled file is not touched by the whole-path repair", async () => {
    const garbled = /** @type {string} */ (decodeCp949(utf8("과제.hwp")));
    const repaired = decodeEntryPath(utf8(`책/${garbled}`), 0x800, new Uint8Array(0));
    assert.deepEqual(repaired.path, ["책", "과제.hwp"]);
    assert.deepEqual(repaired.pathInfo.map((info) => info.repaired), [null, "cp949-utf8"]);

    const archive = buildRawZip([
      { name: cp949("책\\"), versionMadeBy: dosHost, externalAttributes: 0x10 },
      { name: cp949(`책\\${garbled}`), versionMadeBy: dosHost }
    ]);
    const plan = makePlan(await readZip(new Blob([archive])));
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["책/", "책/과제.hwp"]);
    assert.deepEqual(plan.rows.map((row) => row.reasons.map((reason) => reason.code)), [["encoding"], ["repaired", "encoding"]]);

    // What that costs: "caf챕.jpg" (café.jpg, garbled with its folder) looks like a correct Korean name too, and stays.
    const bothGarbled = /** @type {string} */ (decodeCp949(utf8("과제/café.jpg")));
    assert.deepEqual(decodeEntryPath(utf8(bothGarbled), 0x800, new Uint8Array(0)).path, ["과제", "caf챕.jpg"]);
  });

  test("a CP949 path too long for a ZIP header is left out of both archives", async () => {
    // 65,535 UTF-8 bytes each; in CP949 the emoji become "_", the names meet, and " (2)" makes one too long.
    const base = "a".repeat(65531 - 4);
    const plan = makePlan(
      [
        { path: [`${base}\u{1F600}.txt`], blob: new Blob(["1"]) },
        { path: [`${base}\u{1F603}.txt`], blob: new Blob(["2"]) }
      ],
      { cp949: true, replaceNonCp949 }
    );
    assert.deepEqual(plan.rows[1].excluded, { code: "too-long" });
    await createZip(/** @type {any[]} */ (plan.cp949Entries), { encoding: "cp949" });
    await createZip(plan.entries);
  });

  test("a folder spelled in NFC and NFD is shown the same way whatever the order", async () => {
    const macFile = { name: utf8(decomposed("자료/b.txt")), versionMadeBy: unixHost };
    const windowsFolder = { name: cp949("자료\\"), versionMadeBy: dosHost, externalAttributes: 0x10 };
    const nfcFile = { name: utf8("자료/c.txt"), flags: 0x800 };
    for (const entries of [[macFile, windowsFolder], [windowsFolder, macFile], [macFile, nfcFile], [nfcFile, macFile]]) {
      const rows = makePlan(await readZip(new Blob([buildRawZip(entries)]))).rows;
      assert.equal(rows[0].originalName, "자료");
      assert.ok(!rows[0].reasons.some((reason) => reason.code === "jamo"));
    }
  });
});

describe("fifth review", () => {
  const many = 130_000;

  test("a ZIP with 130,000 entries is taken like a small one, alone and next to other files", () => {
    const ascii = { encoding: "ascii", repaired: null };
    const entries = Array.from({ length: many }, (_, index) => ({ path: ["photos", `${index}.jpg`], pathInfo: [ascii, ascii], raw: { crc32: index } }));
    const zip = { kind: "zip", name: "사진첩.zip", size: 1, lastModified: 0, items: entries };
    assert.deepEqual(combineSources(/** @type {any[]} */ ([zip])), entries);

    const memo = { path: ["메모.txt"], blob: new Blob(["x"]), size: 1, lastModified: 0 };
    const inFolder = entries.map((entry) => ({ ...entry, path: ["사진첩", ...entry.path], pathInfo: [null, ...entry.pathInfo] }));
    assert.deepEqual(combineSources(/** @type {any[]} */ ([{ kind: "files", items: [memo] }, zip])), [memo, ...inFolder]);
  });

  test("130,000 files dropped at once, which the browser lists only as files, are all taken", async () => {
    const files = Array.from({ length: many }, (_, index) => new File([], `${index}.txt`, { lastModified: 0 }));
    // A drop without `items`: captureDrop then goes by `files`.
    const sources = await captureDrop(/** @type {any} */ ({ files }))();
    assert.deepEqual(sources.map((source) => source.kind), ["files"]);
    const [{ items }] = /** @type {any[]} */ (sources);
    assert.deepEqual(items.map((item) => item.blob), files);
    assert.deepEqual(items.at(-1), { path: [`${many - 1}.txt`], blob: files.at(-1), size: 0, lastModified: 0 });
  });

  test("when the page cannot load its ZIP reader, the note says so and the ZIP is left out", async () => {
    await withTemporaryFolder(async (folder) => {
      // The page as a browser has it when the request for zip-read.js fails: every module but that one.
      cpSync(fileURLToPath(new URL("../src", import.meta.url)), join(folder, "src"), { recursive: true });
      rmSync(join(folder, "src", "lib", "zip-read.js"));
      // Outside the checkout, Node has to be told that these .js files are modules.
      writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
      const page = await import(pathToFileURL(join(folder, "src", "app", "collect.js")).href);

      const zip = new File([buildRawZip([{ name: utf8("안.txt"), data: utf8("x") }])], "과제.zip", { lastModified: 0 });
      const memo = new File(["x"], "메모.txt", { lastModified: 0 });
      const note = { kind: "error", name: "과제.zip", message: "ZIP을 여는 기능을 불러오지 못해 넣지 않았어요. 페이지를 새로 고친 뒤 다시 넣어 주세요." };
      assert.deepEqual(await page.sourcesFromInput([zip, memo]), [{ kind: "files", items: [{ path: ["메모.txt"], blob: memo, size: 1, lastModified: 0 }] }, note]);
      // Alone, it leaves nothing to show or download: no ZIP inside the new ZIP.
      const alone = await page.sourcesFromInput([zip]);
      assert.deepEqual(alone, [note]);
      assert.deepEqual(page.combineSources(alone), []);
    });
  });

  test("a ZIP that cannot be read still goes in as a file, with the note for what is wrong with it", async () => {
    const good = buildRawZip([{ name: utf8("a.txt"), data: utf8("a") }]);
    const end = good.length - 22;
    const damagedDirectory = good.slice();
    damagedDirectory[new DataView(good.buffer).getUint32(end + 16, true)] ^= 0xff;
    const secondDisk = good.slice();
    secondDisk[end + 4] = 1;

    const notes = [
      [utf8("not a zip"), "ZIP으로 읽을 수 없어 파일 그대로 넣었습니다."],
      [damagedDirectory, "손상된 ZIP이라 안을 읽지 못해 파일 그대로 넣었습니다."],
      [secondDisk, "여러 조각으로 나뉜 ZIP은 열 수 없어 파일 그대로 넣었습니다."]
    ];
    for (const [bytes, message] of notes) {
      const file = new File([bytes], "과제.zip", { lastModified: 0 });
      assert.deepEqual(await sourcesFromInput([file]), [
        { kind: "files", items: [{ path: ["과제.zip"], blob: file, size: file.size, lastModified: 0 }] },
        { kind: "error", name: "과제.zip", message }
      ]);
    }
  });

  test("a ZIP with nothing in it gets a note, alone and next to other files", async () => {
    const memo = new File(["x"], "메모.txt", { lastModified: 0 });
    const note = { kind: "error", name: "빈.zip", message: "비어 있는 ZIP이라 넣을 파일이 없어요." };
    for (const entries of [[], [{ name: utf8("./") }]]) {
      const zip = new File([buildRawZip(entries)], "빈.zip", { lastModified: 0 });
      assert.deepEqual(await sourcesFromInput([zip]), [note]);
      assert.deepEqual((await sourcesFromInput([zip, memo])).slice(1), [note]);
    }
  });

  test("a time before 1970 is read as it is, and the folder made for the file gets the earliest DOS date", async () => {
    // 1969-01-01 00:00:00 UTC. Zip tools write a time before 1970 as a negative number of seconds.
    const seconds = -31_536_000;
    const timestamp = Buffer.alloc(9);
    timestamp.writeUInt16LE(0x5455, 0);
    timestamp.writeUInt16LE(5, 2);
    timestamp.writeUInt8(1, 4);
    timestamp.writeInt32LE(seconds, 5);
    const unix = Buffer.alloc(12);
    unix.writeUInt16LE(0x5855, 0);
    unix.writeUInt16LE(8, 2);
    unix.writeInt32LE(seconds - 60, 4); // access time
    unix.writeInt32LE(seconds, 8); // modification time

    for (const field of [timestamp, unix]) {
      const archive = buildRawZip([{ name: utf8("old/a.txt"), versionMadeBy: unixHost, extra: new Uint8Array(field), data: utf8("a") }]);
      const items = await readZip(new Blob([archive]));
      assert.equal(items[0].lastModified, seconds * 1000);

      // "old" has no entry of its own and takes the file's time. A DOS date cannot be earlier than 1980, and the
      // writer gives a time before 1970 no 0x5455 field (tools disagree on its sign), so every tool reads 1980-01-01.
      const written = await bytesOf(await createZip(makePlan(items).entries));
      const result = inspectZip(written);
      assert.deepEqual(result.errors, []);
      const [folder, file] = result.entries;
      assert.deepEqual([folder.name, file.name], ["old/", "old/a.txt"]);
      assert.deepEqual(folder.dosTime, { year: 1980, month: 1, day: 1, hour: 0, minute: 0, second: 0 });
      assert.equal(folder.unixTime, null);
      // The file is copied with its own fields, and the inspector reads them as readZip does.
      assert.equal(file.unixTime, field === timestamp ? seconds : null);

      // Dropped again, the written ZIP gives the same times and the same bytes.
      const again = await readZip(new Blob([written]));
      assert.deepEqual(again.map((item) => item.lastModified), [new Date(1980, 0, 1).getTime(), seconds * 1000]);
      assert.deepEqual(await bytesOf(await createZip(makePlan(again).entries)), written);
    }
  });

  test("a byte order mark at the start of a name in a ZIP is read, and removed with a reason as in a file's name", async () => {
    const name = "\ufeffa.txt";
    const archive = buildRawZip([{ name: utf8(name), flags: 0x800, data: utf8("x") }]);
    assert.equal(inspectZip(archive).entries[0].name, name, "the inspector reports the name as it is stored");

    const items = await readZip(new Blob([archive]));
    assert.deepEqual(items[0].path, [name]);
    const rowOf = (plan) => [plan.rows[0].originalName, plan.rows[0].fixedName, plan.rows[0].reasons];
    assert.deepEqual(rowOf(makePlan(items)), [name, "a.txt", [{ code: "leading-space" }]]);
    assert.deepEqual(rowOf(makePlan(items)), rowOf(makePlan([{ path: [name], blob: new Blob(["x"]) }])));

    // The same decoder reads the Unicode Path field and puts garbled names back.
    const stored = utf8("stored.txt");
    assert.deepEqual(decodeEntryPath(stored, 0, unicodePathExtra(stored, "\ufeff한글.txt")).path, ["\ufeff한글.txt"]);
    assert.deepEqual(repairGarbledName(decodeCp437(utf8("\ufeff한글.txt"))), { name: "\ufeff한글.txt", how: "cp437-utf8" });

    // These bytes are valid CP949 as well. The guess from the look of the name stays UTF-8: the mark is not a letter.
    assert.deepEqual(decodeEntryPath(utf8("\ufeffécole.txt"), 0, new Uint8Array(0)).path, ["\ufeffécole.txt"]);

    // A garbled path behind the mark is put back as it is without the mark, folder and file together.
    const garbled = decodeCp437(cp949("과제/캡처.PNG"));
    const repaired = { encoding: "utf8-flag", repaired: "cp437-cp949" };
    const behindMark = decodeEntryPath(utf8(`\ufeff${garbled}`), 0x800, new Uint8Array(0));
    assert.deepEqual([behindMark.path, behindMark.pathInfo], [["\ufeff과제", "캡처.PNG"], [repaired, repaired]]);
    assert.deepEqual(decodeEntryPath(utf8(garbled), 0x800, new Uint8Array(0)).path, ["과제", "캡처.PNG"]);

    // Only the first U+FEFF is the mark. A second one is a character of the name, and with it nothing is found garbled.
    const twice = decodeEntryPath(utf8(`\ufeff\ufeff${garbled}`), 0x800, new Uint8Array(0));
    assert.deepEqual([twice.path, twice.pathInfo.map((info) => info.repaired)], [`\ufeff\ufeff${garbled}`.split("/"), [null, null]]);

    // So is a U+FEFF that does not begin the name, also where what stands in front of it is left out of the path.
    for (const front of ["./", "/", "../"]) {
      const further = decodeEntryPath(utf8(`${front}\ufeff${garbled}`), 0x800, new Uint8Array(0));
      assert.deepEqual([further.path, further.pathInfo.map((info) => info.repaired)], [`\ufeff${garbled}`.split("/"), [null, null]]);
    }
  });

  test("zip-inspect started through a symbolic link checks the file, as when started by its own path", async () => {
    await withTemporaryFolder(async (folder) => {
      const script = fileURLToPath(new URL("../scripts/zip-inspect.mjs", import.meta.url));
      const link = join(folder, "inspect.mjs");
      symlinkSync(script, link);
      const good = join(folder, "good.zip");
      writeFileSync(good, await bytesOf(await createZip([{ name: "a.txt", blob: new Blob(["a"]), lastModified: 0 }])));
      const bad = join(folder, "bad.zip");
      writeFileSync(bad, "not a ZIP, only some text that is longer than an end record");

      const run = (...args) => spawnSync(process.execPath, args, { encoding: "utf8" });
      for (const [file, status, output] of [[good, 0, /^OK: 1 entries$/m], [bad, 1, /^FAILED:$/m]]) {
        const direct = run(script, file);
        assert.equal(direct.status, status, direct.stderr);
        assert.match(direct.stdout, output);
        const linked = run(link, file);
        assert.deepEqual([linked.status, linked.stdout, linked.stderr], [direct.status, direct.stdout, direct.stderr]);
      }

      // Imported, it checks nothing: by a script and by -e that are given the bad ZIP (after -e the ZIP's path is in
      // process.argv[1], where a script's path would be), and by -e alone, where node has no script path at all.
      const importIt = `await import(${JSON.stringify(pathToFileURL(link).href)}); console.log("imported");`;
      const importer = join(folder, "importer.mjs");
      writeFileSync(importer, importIt);
      const byEval = ["--input-type=module", "-e", importIt];
      for (const imported of [run(importer, bad), run(...byEval, bad), run(...byEval)]) {
        assert.deepEqual([imported.status, imported.stdout, imported.stderr], [0, "imported\n", ""]);
      }
    });
  });
});

describe("crafted ZIPs", () => {
  /** What the page makes of the dropped files. @param {File[]} files */
  const planOf = async (...files) => makePlan(combineSources(await sourcesFromInput(files)));

  test("a name with as many folders as a ZIP can say, 32,767, gets a list; what else is in the ZIP is taken", async () => {
    const name = utf8(`${"a/".repeat(32_767)}f`);
    assert.equal(name.length, 0xffff);
    const plan = await planOf(new File([buildRawZip([{ name, data: utf8("x") }, { name: utf8("a/과제.hwp"), data: utf8("hwp") }])], "깊은 폴더.zip"));

    assert.deepEqual(plan.rows.filter((row) => row.excluded).map((row) => [row.depth, row.excluded]), [[256, { code: "too-deep" }]]);
    const { entries, errors } = inspectZip(await bytesOf(await createZip(plan.entries)));
    assert.deepEqual(errors, []);
    assert.deepEqual([entries.length, entries.at(-1).name], [257, "a/과제.hwp"]);
  });

  test('a file entry called "." or ".." has no name: it is left out, whether the ZIP comes alone or next to other files', async () => {
    // "./" is no such file: some tools write it for the folder all the others are in.
    const entries = [".", "..", "a.txt", "./"].map((name) => ({ name: utf8(name), data: name.endsWith("/") ? undefined : utf8("x") }));
    const zip = new File([buildRawZip(entries)], "과제.zip");
    assert.deepEqual((await planOf(zip)).rows.map((row) => row.fixedPath), ["a.txt"]);
    assert.deepEqual((await planOf(zip, new File(["x"], "memo.txt"))).rows.map((row) => row.fixedPath), ["memo.txt", "과제", "과제/a.txt"]);
  });
});
