// The ZIP writer and reader, checked with scripts/zip-inspect.mjs and, where they are installed, with Python's
// zipfile, Info-ZIP unzip, libarchive (bsdtar) and macOS ditto.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { crc32 as zlibCrc32 } from "node:zlib";
import { inspectZip } from "../scripts/zip-inspect.mjs";
import { encodeCp949, replaceNonCp949 } from "../src/lib/cp949.js";
import { blobCrc32, crc32 } from "../src/lib/crc32.js";
import { makePlan } from "../src/lib/plan.js";
import { decodeCp437, decodeEntryPath, repairGarbledName } from "../src/lib/zip-names.js";
import { ZipReadError, readZip } from "../src/lib/zip-read.js";
import { ZipNameError, ZipReadFileError, createZip, toDosDateTime } from "../src/lib/zip-write.js";
import { buildRawZip, unicodePathExtra } from "./rawzip.js";
import { decomposed, sameSpelling, withTemporaryFolder } from "./support.js";
import { hasCommand, hasPython, python } from "./tools.js";

const utf8 = (text) => new TextEncoder().encode(text);
// Linux unzip writes non-ASCII names as "#Uxxxx" under the C locale, which build machines often use.
const utf8Locale = { ...process.env, LC_ALL: "C.UTF-8" };
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

// 2024-03-15 12:04:05 in Seoul (npm test runs with TZ=Asia/Seoul; the checks below use the same local time).
const baseTime = Date.UTC(2024, 2, 15, 3, 4, 5);
const report = randomBytes(1000);

function sampleItems() {
  return [
    { path: [decomposed("과제"), decomposed("보고서.hwp")], blob: new Blob([utf8("보고서 내용")]), lastModified: baseTime },
    { path: [decomposed("과제"), "CON.txt"], blob: new Blob(["con"]), lastModified: baseTime + 1000 },
    { path: [decomposed("과제"), "빈 폴더"], isDirectory: true, lastModified: baseTime + 2000 },
    { path: ["report.pdf"], blob: new Blob([report]), lastModified: baseTime + 3000 },
    { path: ["empty.txt"], blob: new Blob([]), lastModified: baseTime },
    { path: [decomposed("과제.docx")], blob: new Blob(["nfd"]), lastModified: baseTime },
    { path: ["과제.docx"], blob: new Blob(["nfc"]), lastModified: baseTime },
    { path: ["사진😀.jpg"], blob: new Blob(["emoji"]), lastModified: baseTime }
  ];
}

const expectedNames = [
  "과제/",
  "과제/보고서.hwp",
  "과제/_CON.txt",
  "과제/빈 폴더/",
  "report.pdf",
  "empty.txt",
  "과제 (2).docx",
  "과제.docx",
  "사진😀.jpg"
];
const expectedCp949Names = expectedNames.map((name) => name.replace("😀", "_"));

/** The local time of an entry's DOS fields, compared with what the writer was given. */
function assertDosTime(entry, milliseconds) {
  const date = new Date(milliseconds);
  assert.deepEqual(
    entry.dosTime,
    {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds() - (date.getSeconds() % 2)
    },
    entry.name
  );
}

describe("crc32", () => {
  test("matches zlib for every length up to 100 and for chained calls", async () => {
    for (let length = 0; length <= 100; length += 1) {
      const data = randomBytes(length);
      assert.equal(crc32(data), zlibCrc32(data) >>> 0, `length ${length}`);
    }
    const big = randomBytes(3 * 1024 * 1024 + 7);
    assert.equal(crc32(big.subarray(1000), crc32(big.subarray(0, 1000))), zlibCrc32(big) >>> 0);
    assert.equal(await blobCrc32(new Blob([big])), zlibCrc32(big) >>> 0);
  });
});

describe("createZip, UTF-8", () => {
  test("names are NFC with bit 11 on every entry, folders come first, data and times are kept", async () => {
    const plan = makePlan(sampleItems());
    const bytes = await bytesOf(await createZip(plan.entries));
    const result = inspectZip(bytes);

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.entries.map((entry) => entry.name), expectedNames);
    assert.ok(result.entries.every((entry) => entry.flags & 0x800), "bit 11 also on ASCII names");
    assert.equal(Buffer.from(result.entries[1].data).toString("utf8"), "보고서 내용");
    assert.deepEqual(Buffer.from(result.entries[4].data), report);
    assert.equal(result.entries[5].uncompressedSize, 0);

    // The folder "과제" has no time of its own and takes its newest content's ("빈 폴더").
    const times = [baseTime + 2000, baseTime, baseTime + 1000, baseTime + 2000, baseTime + 3000, baseTime, baseTime, baseTime, baseTime];
    result.entries.forEach((entry, index) => {
      assertDosTime(entry, times[index]);
      assert.equal(entry.unixTime, Math.floor(times[index] / 1000), entry.name);
    });
    assert.equal(result.entries[1].dosTime.second, 4, "12:04:05 is written as 12:04:04 (two-second steps)");
  });

  test("an empty archive", async () => {
    const result = inspectZip(await bytesOf(await createZip([])));
    assert.deepEqual(result.errors, []);
    assert.equal(result.entries.length, 0);
  });

  test("ZIP64 records when asked for", async () => {
    const result = inspectZip(await bytesOf(await createZip(makePlan(sampleItems()).entries, { zip64: "always" })));
    assert.deepEqual(result.errors, []);
    assert.ok(result.zip64);
    assert.ok(result.entries.every((entry) => entry.zip64));
  });

  test("progress reaches the total, and an aborted write stops", async () => {
    const plan = makePlan(sampleItems());
    const seen = [];
    await createZip(plan.entries, { onProgress: (progress) => seen.push(progress) });
    const total = 3 + 3 + 3 + 5 + report.length + utf8("보고서 내용").length;
    assert.deepEqual(seen.at(-1), { doneBytes: total, totalBytes: total });

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(createZip(plan.entries, { signal: controller.signal }), { name: "AbortError" });
  });

  test("a 64 MB file is streamed, not copied", async () => {
    const chunk = randomBytes(1024 * 1024);
    const big = new Blob(Array.from({ length: 64 }, () => chunk));
    const archive = await createZip([{ name: "big.bin", blob: big, lastModified: baseTime }]);
    assert.equal(archive.size, big.size + 30 + 7 + 9 + 46 + 7 + 9 + 22);

    const result = inspectZip(await bytesOf(archive));
    assert.deepEqual(result.errors, []);
    assert.equal(result.entries[0].crc32, zlibCrc32(Buffer.concat(Array.from({ length: 64 }, () => chunk))) >>> 0);
  });

  test("DOS times are clamped to 1980–2107", () => {
    assert.deepEqual(toDosDateTime(new Date(1970, 0, 1).getTime()), { dosTime: 0, dosDate: 33 });
    assert.deepEqual(toDosDateTime(new Date(2200, 0, 1).getTime()), { dosTime: 0xbf7d, dosDate: 0xff9f });
    assert.deepEqual(toDosDateTime(Number.NaN), { dosTime: 0, dosDate: 33 });
  });
});

describe("createZip, CP949", () => {
  test("names are CP949 bytes with bit 11 off, and decode back", async () => {
    const plan = makePlan(sampleItems(), { cp949: true, replaceNonCp949 });
    const bytes = await bytesOf(await createZip(/** @type {any[]} */ (plan.cp949Entries), { encoding: "cp949" }));
    const result = inspectZip(bytes, { encoding: "cp949" });

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.entries.map((entry) => entry.name), expectedCp949Names);
    assert.ok(result.entries.every((entry) => (entry.flags & 0x800) === 0));
    assert.deepEqual(result.entries[1].nameBytes, [...(encodeCp949("과제/보고서.hwp") ?? [])]);
    assert.ok(!inspectZip(bytes).ok, "the UTF-8 check rejects it");
  });

  test("a name without a CP949 spelling is refused, not written wrong", async () => {
    await assert.rejects(createZip([{ name: "사진😀.jpg", blob: new Blob([]) }], { encoding: "cp949" }), ZipNameError);
  });
});

describe("createZip, small data", () => {
  const small = (index) => ({ name: utf8(`파일 ${index}.txt`), data: utf8(`내용 ${index}`) });
  /** The entries of an archive as the page passes them on. */
  const entriesOf = async (archive) => (await readZip(archive)).map(({ path, raw }) => ({ name: path.join("/"), raw }));
  /** Tells `note` how the data of `blob` is asked for: by "slice", "stream" or "arrayBuffer". */
  function watched(blob, note) {
    for (const method of ["slice", "stream", "arrayBuffer"]) {
      blob[method] = (...values) => {
        note(method);
        return Blob.prototype[method].apply(blob, values);
      };
    }
    return blob;
  }
  /** Makes `blob` a file that has changed on disk: it still has its size and gives slices, but cannot be read. */
  const changed = (blob) =>
    Object.assign(blob, {
      slice: (...range) => changed(Blob.prototype.slice.apply(blob, range)),
      stream: () => new ReadableStream({ start: (controller) => controller.error(new DOMException("changed", "NotReadableError")) }),
      arrayBuffer: () => Promise.reject(new DOMException("changed", "NotReadableError"))
    });
  /** Makes `blob` a file that has lost its end, in a browser that reads what is left: it still has its size. */
  const shortened = (blob, left) => {
    const rest = () => Blob.prototype.slice.call(blob, 0, Math.max(0, left));
    return Object.assign(blob, {
      slice: (start, end) => shortened(Blob.prototype.slice.call(blob, start, end), left - start),
      stream: () => rest().stream(),
      arrayBuffer: () => rest().arrayBuffer()
    });
  };

  test("the archive is the same whether data goes in as bytes, as files and slices, or both", async () => {
    const stretch = 64 * 1024;
    const data = [3, 0, stretch, 40_000, stretch + 1, 50_000, 7].map((size) => randomBytes(size));
    const archive = new Blob([buildRawZip([...data.map((bytes, index) => ({ name: utf8(`${index}`), data: bytes })), { name: utf8("폴더/") }])]);
    const cutOff = archive.slice(0, archive.size - 40_000);
    const sizes = await entriesOf(archive);
    const many = await entriesOf(new Blob([buildRawZip(Array.from({ length: 300 }, (_, index) => small(index)))]));
    const withRaw = (entry, change) => ({ ...entry, raw: { ...entry.raw, ...change } });
    const cases = {
      "in order": sizes,
      "out of order": many.toReversed(),
      "from two archives in turn": many.flatMap((entry, index) => [entry, sizes[index % sizes.length]]),
      "overlapping": many.map((entry, index) => withRaw(entry, { dataOffset: 40 + index * 3, compressedSize: 100 + index })),
      "from an archive that is cut off": sizes.map((entry) => withRaw(entry, { archive: cutOff })),
      "from below zero": many.map((entry, index) => withRaw(entry, { dataOffset: index - 150 })),
      "up to the end of a stretch and one byte past it": [
        { dataOffset: 100 },
        { dataOffset: 1100, compressedSize: stretch - 1000 },
        { dataOffset: 1100, compressedSize: stretch - 999 }
      ].map((change) => withRaw(sizes[0], change)),
      "folders": [{ name: "새 폴더/", lastModified: baseTime }, withRaw({ ...sizes[0], name: "암호 표시가 있는 폴더/" }, { flags: 1 })],
      "new files": [...data.map((bytes, index) => ({ name: `${index}`, blob: new Blob([bytes]), lastModified: baseTime })), { name: "빈 파일", lastModified: baseTime }]
    };
    for (const encoding of ["utf8", "cp949"]) {
      for (const [name, entries] of Object.entries(cases)) {
        const expected = await bytesOf(await createZip(entries, { encoding, memoryLimit: 0 }));
        for (const memoryLimit of [undefined, 100, 100_000]) {
          const bytes = await bytesOf(await createZip(entries, { encoding, memoryLimit }));
          assert.ok(Buffer.from(bytes).equals(expected), `${name}, ${encoding}, limit ${memoryLimit}`);
        }
      }
      await assert.rejects(createZip([withRaw(sizes[0], { flags: 1 })], { encoding }), /Encrypted/);
    }
  });

  test("thousands of small entries are copied with a few reads", async () => {
    const archive = new Blob([buildRawZip(Array.from({ length: 5000 }, (_, index) => small(index)))]);
    const entries = await entriesOf(archive);
    let slices = 0;
    watched(archive, () => (slices += 1));
    assert.deepEqual(inspectZip(await bytesOf(await createZip(entries))).errors, []);
    assert.ok(slices < 20, `${slices} slices for ${entries.length} entries`);
  });

  test("small data goes in as bytes of its own up to the limit; larger data and what is beyond it does not", async () => {
    const archive = new Blob([buildRawZip([100, 70_000].map((size) => ({ name: utf8(`${size}`), data: randomBytes(size) })))]);
    const asked = [];
    const files = [101, 70_001, 102].map((size) => {
      const blob = watched(new Blob([randomBytes(size)]), (method) => asked.push(`${size}: ${method}`));
      return { name: `${size}`, blob };
    });
    const entries = [...(await entriesOf(archive)), ...files];
    const progress = [];
    // The parts that the new archive is put together from.
    let parts = [];
    const { Blob: RealBlob } = globalThis;
    globalThis.Blob = class extends RealBlob {
      constructor(list, options) {
        super(list, options);
        parts = list;
      }
    };
    try {
      await createZip(entries, { memoryLimit: 250, onProgress: ({ doneBytes }) => progress.push(doneBytes) });
    } finally {
      globalThis.Blob = RealBlob;
    }

    assert.deepEqual(parts.filter((part) => part instanceof RealBlob).map((blob) => blob.size), [70_000, 70_001, 102]);
    assert.ok(parts.every((part) => part instanceof RealBlob || part.buffer.byteLength === part.length), "no view of a larger buffer");
    assert.deepEqual(asked.sort(), ["101: arrayBuffer", "102: stream", "70001: stream"]);
    assert.deepEqual([progress[0], progress[1], progress.at(-1)], [0, 101, 101 + 70_001 + 102]);
  });

  test("a small file that cannot be read is named when its turn comes", async () => {
    const entries = [
      { name: "a.txt", blob: new Blob(["a"]) },
      { name: "사진😀.jpg", blob: new Blob(["b"]) },
      { name: "과제/바뀐 파일.txt", blob: changed(new Blob(["c"])) },
      { name: "d.txt", blob: changed(new Blob(["d"])) }
    ];
    await assert.rejects(createZip(entries), (error) => error instanceof ZipReadFileError && error.entryName === "과제/바뀐 파일.txt");
    await assert.rejects(createZip(entries, { encoding: "cp949" }), ZipNameError);
  });

  test("a ZIP that changed after it was added is an error, whatever the size of its entries", async () => {
    for (const size of [10, 100_000]) {
      const archive = new File([buildRawZip([{ name: utf8("a.txt"), data: randomBytes(size) }])], "과제.zip");
      const entries = await entriesOf(archive);
      changed(archive);
      await assert.rejects(createZip(entries), (error) => error instanceof ZipReadFileError && error.entryName === "과제.zip");
    }
  });

  test("a file or a ZIP that lost its end is an error too, even if the browser reads what is left", async () => {
    for (const size of [10, 100_000]) {
      await assert.rejects(createZip([{ name: "a.txt", blob: shortened(new Blob([randomBytes(size)]), size - 1) }]), ZipReadFileError);
    }
    const archive = new File([buildRawZip([10, 100_000].map((size) => ({ name: utf8(`${size}`), data: randomBytes(size) })))], "과제.zip");
    const entries = await entriesOf(archive);
    // Behind the stretch that is read for the small entry.
    shortened(archive, 90_000);
    await assert.rejects(createZip(entries), (error) => error instanceof ZipReadFileError && error.entryName === "과제.zip");
  });

  test("once it is stopped, a build of many small files reads hardly any more of them", async () => {
    const controller = new AbortController();
    let reads = 0;
    const note = () => {
      reads += 1;
      if (reads === 100) controller.abort();
    };
    const entries = Array.from({ length: 1000 }, (_, index) => ({ name: `${index}.txt`, blob: watched(new Blob([`${index}`]), note) }));
    await assert.rejects(createZip(entries, { signal: controller.signal }), { name: "AbortError" });
    assert.ok(reads < 150, `${reads} reads`);
  });
});

describe("other tools read the archives", () => {
  const pythonRead = `
import json, sys, zipfile
args = json.load(sys.stdin)
out = {"entries": []}
with zipfile.ZipFile(args["path"]) as z:
    out["testzip"] = z.testzip()
    for i in z.infolist():
        name = i.filename
        if args["encoding"] == "cp949":
            name = name.encode("cp437").decode("cp949")
        out["entries"].append({"name": name, "flags": i.flag_bits, "data": "" if i.is_dir() else z.read(i).hex(), "time": list(i.date_time)})
print(json.dumps(out))
`;

  async function writeArchives(folder) {
    const plan = makePlan(sampleItems(), { cp949: true, replaceNonCp949 });
    const paths = { utf8: join(folder, "fixed-files.zip"), cp949: join(folder, "fixed-files-cp949.zip"), zip64: join(folder, "zip64.zip") };
    writeFileSync(paths.utf8, await bytesOf(await createZip(plan.entries)));
    writeFileSync(paths.cp949, await bytesOf(await createZip(/** @type {any[]} */ (plan.cp949Entries), { encoding: "cp949" })));
    writeFileSync(paths.zip64, await bytesOf(await createZip(plan.entries, { zip64: "always" })));
    return paths;
  }

  test("Python zipfile: names, flags, CRCs, data, times", { skip: !hasPython && "python3 missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const paths = await writeArchives(folder);
      for (const [kind, path] of Object.entries(paths)) {
        const encoding = kind === "cp949" ? "cp949" : "utf8";
        const result = python(pythonRead, { path, encoding });
        assert.equal(result.testzip, null, `${kind}: every CRC matches`);
        assert.deepEqual(result.entries.map((entry) => entry.name), encoding === "cp949" ? expectedCp949Names : expectedNames, kind);
        assert.ok(result.entries.every((entry) => Boolean(entry.flags & 0x800) === (encoding === "utf8")), kind);
        assert.equal(result.entries[4].data, report.toString("hex"));
        assert.deepEqual(result.entries[1].time, [2024, 3, 15, 12, 4, 4]);
      }
    });
  });

  test("Info-ZIP unzip tests every archive and extracts NFC names with their times", { skip: !hasCommand("unzip") && "unzip missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const paths = await writeArchives(folder);
      for (const path of Object.values(paths)) {
        const tested = spawnSync("unzip", ["-t", path], { encoding: "utf8", env: utf8Locale });
        assert.equal(tested.status, 0, tested.stdout + tested.stderr);
      }

      const out = join(folder, "unzipped");
      execFileSync("unzip", ["-q", paths.utf8, "-d", out], { env: utf8Locale });
      assert.deepEqual(readdirSync(out).sort(), ["empty.txt", "report.pdf", "사진😀.jpg", "과제", "과제 (2).docx", "과제.docx"].sort());
      assert.deepEqual(readdirSync(join(out, "과제")).sort(), ["_CON.txt", "보고서.hwp", "빈 폴더"].sort());
      assert.equal(statSync(join(out, "report.pdf")).mtimeMs, Math.floor((baseTime + 3000) / 1000) * 1000);
      assert.deepEqual(readFileSync(join(out, "report.pdf")), report);
    });
  });

  test("libarchive (bsdtar, as in Windows 11) lists the names, CP949 included", { skip: !hasCommand("bsdtar") && "bsdtar missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const paths = await writeArchives(folder);
      const env = { ...process.env, LC_ALL: "en_US.UTF-8" };
      // bsdtar on macOS prints names decomposed (it converts to the Mac's UTF-8), so they are compared after NFC.
      const list = (args) => execFileSync("bsdtar", args, { encoding: "utf8", env }).trim().split("\n").map((name) => name.normalize("NFC"));
      assert.deepEqual(list(["-tf", paths.utf8]), expectedNames);
      assert.deepEqual(list(["-tf", paths.zip64]), expectedNames);
      assert.deepEqual(list(["--options", "hdrcharset=CP949", "-tf", paths.cp949]), expectedCp949Names);
    });
  });

  test("macOS ditto (Archive Utility's engine) extracts the archive", { skip: !hasCommand("ditto") && "ditto missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const paths = await writeArchives(folder);
      const out = join(folder, "ditto");
      execFileSync("ditto", ["-x", "-k", paths.utf8, out]);
      const names = readdirSync(out).map((name) => name.normalize("NFC")).sort();
      assert.deepEqual(names, ["empty.txt", "report.pdf", "사진😀.jpg", "과제", "과제 (2).docx", "과제.docx"].sort());
      assert.deepEqual(readFileSync(join(out, "report.pdf")), report);
      assert.ok(Math.abs(statSync(join(out, "report.pdf")).mtimeMs - (baseTime + 3000)) < 2000);
    });
  });
});

describe("zip-inspect catches what it should", () => {
  async function zipOf(names) {
    const entries = names.map((name) => ({ name, blob: name.endsWith("/") ? undefined : new Blob(["x"]), lastModified: baseTime }));
    return bytesOf(await createZip(entries));
  }
  const errorsOf = (bytes, options) => inspectZip(bytes, options).errors.join("\n");

  test("a fine archive passes", async () => {
    assert.equal(errorsOf(await zipOf(["a/", "a/b.txt"])), "");
  });

  test("NFD names, forbidden characters, device names, trailing dots, duplicates, missing folders", async () => {
    assert.match(errorsOf(await zipOf([decomposed("한글.txt")])), /not NFC/);
    assert.match(errorsOf(await zipOf(["a:b.txt"])), /forbids/);
    assert.match(errorsOf(await zipOf(["CON.txt"])), /device name/);
    assert.match(errorsOf(await zipOf(["a."])), /ends with a dot/);
    assert.match(errorsOf(await zipOf(["A.txt", "a.txt"])), /same path for Windows/);
    assert.match(errorsOf(await zipOf(["dir/a.txt"])), /has no entry/);
    assert.match(errorsOf(await zipOf(["../a.txt"])), /"\.\." segment/);
  });

  test("bit 11 missing, damaged data, headers that disagree", async () => {
    const good = await zipOf(["a.txt"]);

    const noFlag = good.slice();
    const view = new DataView(noFlag.buffer);
    const central = view.getUint32(noFlag.length - 6, true);
    view.setUint16(6, 0, true);
    view.setUint16(central + 8, 0, true);
    assert.match(errorsOf(noFlag), /bit 11/);

    const damaged = good.slice();
    damaged[30 + 5 + 9] ^= 0xff;
    assert.match(errorsOf(damaged), /does not match its size and CRC/);

    const mismatch = good.slice();
    new DataView(mismatch.buffer).setUint16(6, 0x0802, true);
    assert.match(errorsOf(mismatch), /flags differ/);

    assert.match(errorsOf(good.subarray(0, good.length - 1)), /no end of central directory/);
  });
});

describe("readZip", () => {
  const encodingsOf = (items) => items.map((item) => item.pathInfo.map((info) => info.encoding));
  // An ASCII name has the same bytes in every encoding.
  const allReadAs = (encoding, names) => names.map((name) => name.split("/").filter(Boolean).map((part) => (/^[\x00-\x7f]*$/.test(part) ? "ascii" : encoding)));

  test("re-zipping this site's own archive gives the same bytes", async () => {
    const first = await bytesOf(await createZip(makePlan(sampleItems()).entries));
    const items = await readZip(new Blob([first]));

    assert.deepEqual(items.map((item) => item.path.join("/") + (item.isDirectory ? "/" : "")), expectedNames);
    assert.deepEqual(encodingsOf(items), allReadAs("utf8-flag", expectedNames));
    assert.ok(items.every((item) => item.error === null));
    assert.equal(items[4].lastModified, Math.floor((baseTime + 3000) / 1000) * 1000);
    assert.equal(items[4].size, report.length);

    const second = await bytesOf(await createZip(makePlan(items).entries));
    assert.deepEqual(second, first);
  });

  test("a CP949 archive reads back as CP949", async () => {
    const plan = makePlan(sampleItems(), { cp949: true, replaceNonCp949 });
    const bytes = await bytesOf(await createZip(/** @type {any[]} */ (plan.cp949Entries), { encoding: "cp949" }));
    const items = await readZip(new Blob([bytes]));
    assert.deepEqual(encodingsOf(items), allReadAs("cp949", expectedCp949Names));
    assert.deepEqual(items.map((item) => item.path.join("/") + (item.isDirectory ? "/" : "")), expectedCp949Names);
  });

  test("Python archives: deflated NFD names, data descriptors, forced ZIP64, a comment, data in front", { skip: !hasPython && "python3 missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const contents = { [decomposed("과제/보고서.hwp")]: "보고서 ".repeat(500), [decomposed("사진.jpg")]: "jpg", "plain.txt": "plain" };
      const script = `
import json, sys, zipfile, io
args = json.load(sys.stdin)
def build(path, unseekable=False, zip64=False, comment=b""):
    class Unseekable(io.RawIOBase):
        def __init__(self): self.parts = []
        def writable(self): return True
        def write(self, b): self.parts.append(bytes(b)); return len(b)
    target = Unseekable() if unseekable else open(path, "wb")
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for name, text in args["contents"].items():
            info = zipfile.ZipInfo(name, (2023, 7, 1, 9, 30, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            with z.open(info, "w", force_zip64=zip64) as f:
                f.write(text.encode("utf-8"))
        z.comment = comment
    if unseekable:
        open(path, "wb").write(b"".join(target.parts))
build(args["folder"] + "/plain.zip")
build(args["folder"] + "/descriptor.zip", unseekable=True)
build(args["folder"] + "/zip64.zip", zip64=True)
build(args["folder"] + "/comment.zip", comment="코멘트".encode("utf-8"))
print(json.dumps(True))
`;
      python(script, { folder, contents });
      const prefixed = Buffer.concat([randomBytes(300), readFileSync(join(folder, "plain.zip"))]);

      const archives = {
        plain: readFileSync(join(folder, "plain.zip")),
        descriptor: readFileSync(join(folder, "descriptor.zip")),
        zip64: readFileSync(join(folder, "zip64.zip")),
        comment: readFileSync(join(folder, "comment.zip")),
        prefixed
      };
      assert.ok(new DataView(archives.descriptor.buffer, archives.descriptor.byteOffset).getUint16(6, true) & 0x8, "Python wrote a data descriptor");

      for (const [kind, bytes] of Object.entries(archives)) {
        const items = await readZip(new Blob([bytes]));
        assert.deepEqual(items.map((item) => item.error), [null, null, null], kind);
        assert.deepEqual(encodingsOf(items), [["utf8-flag", "utf8-flag"], ["utf8-flag"], ["ascii"]], kind);

        const plan = makePlan(items);
        assert.deepEqual(plan.entries.map((entry) => entry.name), ["과제/", "과제/보고서.hwp", "사진.jpg", "plain.txt"], kind);
        const result = inspectZip(await bytesOf(await createZip(plan.entries)));
        assert.deepEqual(result.errors, [], kind);
        assert.equal(Buffer.from(result.entries[1].data).toString("utf8"), "보고서 ".repeat(500), `${kind}: the deflated data is copied as it is`);
        assert.equal(result.entries[1].method, 8);
        assert.deepEqual(result.entries[1].dosTime, { year: 2023, month: 7, day: 1, hour: 9, minute: 30, second: 0 }, kind);
      }
    });
  });

  test("macOS ditto archive: NFD UTF-8 names without the flag, __MACOSX left out", { skip: !hasCommand("ditto") && "ditto missing" }, async () => {
    await withTemporaryFolder(async (folder) => {
      const source = join(folder, decomposed("과제"));
      mkdirSync(source);
      writeFileSync(join(source, decomposed("보고서.hwp")), "hwp");
      writeFileSync(join(source, ".DS_Store"), "junk");
      execFileSync("xattr", ["-w", "com.example.test", "1", join(source, decomposed("보고서.hwp"))]);
      const time = new Date(2022, 4, 6, 7, 8, 10);
      utimesSync(join(source, decomposed("보고서.hwp")), time, time);
      const archivePath = join(folder, "mac.zip");
      execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", source, archivePath]);

      const items = await readZip(new Blob([readFileSync(archivePath)]));
      const report = items.find((item) => item.path.at(-1) === decomposed("보고서.hwp"));
      assert.ok(report, "the NFD name is read as it is stored");
      assert.deepEqual(encodingsOf([report]), [["utf8", "utf8"]]);

      const plan = makePlan(items);
      assert.deepEqual(plan.entries.map((entry) => entry.name), ["과제/", "과제/보고서.hwp"]);
      assert.ok(plan.rows.some((row) => row.originalPath === "__MACOSX" && row.excluded?.code === "mac-metadata"));
      assert.ok(plan.rows.some((row) => row.originalName === ".DS_Store" && row.excluded));

      const bytes = await bytesOf(await createZip(plan.entries));
      const result = inspectZip(bytes);
      assert.deepEqual(result.errors, []);
      assert.equal(Buffer.from(result.entries[1].data).toString(), "hwp");

      if (hasCommand("unzip")) {
        writeFileSync(join(folder, "fixed.zip"), bytes);
        execFileSync("unzip", ["-q", join(folder, "fixed.zip"), "-d", join(folder, "out")], { env: utf8Locale });
        assert.deepEqual(readdirSync(join(folder, "out", "과제")), ["보고서.hwp"], "extracted under the NFC name");
        assert.ok(Math.abs(statSync(join(folder, "out", "과제", "보고서.hwp")).mtimeMs - time.getTime()) < 2000, "time kept");
      }
    });
  });

  test("CP949 names without the flag, backslash separators, a Unicode Path field, an encrypted entry", async () => {
    const cp949 = (text) => /** @type {Uint8Array} */ (encodeCp949(text));
    const garbled = cp949("숙제.hwp");
    const bytes = buildRawZip([
      { name: cp949("과제\\보고서.hwp"), data: utf8("a") },
      { name: garbled, extra: unicodePathExtra(garbled, "진짜 이름.hwp"), data: utf8("b") },
      { name: utf8("wrong-crc.txt"), extra: unicodePathExtra(utf8("other"), "무시.txt") },
      { name: utf8("secret.txt"), flags: 1, data: utf8("c") },
      { name: cp949("깨진.txt"), flags: 0x800 }
    ]);

    const items = await readZip(new Blob([bytes]));
    assert.deepEqual(items.map((item) => item.path), [["과제", "보고서.hwp"], ["진짜 이름.hwp"], ["wrong-crc.txt"], ["secret.txt"], ["깨진.txt"]]);
    assert.deepEqual(encodingsOf(items), [["cp949", "cp949"], ["unicode-path"], ["ascii"], ["ascii"], ["cp949"]]);
    assert.deepEqual(items.map((item) => item.error), [null, null, null, "encrypted", null]);

    const plan = makePlan(items);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["과제/", "과제/보고서.hwp", "진짜 이름.hwp", "wrong-crc.txt", "깨진.txt"]);
    assert.deepEqual(plan.rows.find((row) => row.originalName === "secret.txt")?.excluded, { code: "encrypted" });
    assert.deepEqual(inspectZip(await bytesOf(await createZip(plan.entries))).errors, []);
  });

  test("an archive comment and data in front of the archive", async () => {
    const plain = buildRawZip([{ name: utf8("a.txt"), data: utf8("a") }], { comment: utf8("comment") });
    assert.deepEqual((await readZip(new Blob([plain]))).map((item) => item.path), [["a.txt"]]);

    const prefixed = new Uint8Array([...randomBytes(500), ...plain]);
    const items = await readZip(new Blob([prefixed]));
    assert.deepEqual(items.map((item) => [item.path, item.error]), [[["a.txt"], null]]);
    const result = inspectZip(await bytesOf(await createZip(makePlan(items).entries)));
    assert.equal(Buffer.from(result.entries[0].data).toString(), "a");
  });

  test("thousands of small entries are listed with a few reads, and each gets its own header in any order", async () => {
    const count = 5000;
    const entries = Array.from({ length: count }, (_, index) => ({
      name: utf8(`자료/${10000 + index}.txt`),
      extra: new Uint8Array([0x99, 0x99, 2, 0, index & 0xff, index >> 8]),
      data: utf8(`내용 ${index}`)
    }));
    const inOrder = buildRawZip(entries);
    // The same archive with the records of its central directory, all equally long, the other way round.
    const reversed = inOrder.slice();
    const end = inOrder.length - 22;
    const recordLength = 46 + entries[0].name.length + entries[0].extra.length;
    for (let index = 1; index <= count; index += 1) {
      reversed.set(inOrder.subarray(end - index * recordLength, end - (index - 1) * recordLength), end - (count + 1 - index) * recordLength);
    }

    for (const [bytes, expected] of [[inOrder, entries], [reversed, entries.toReversed()]]) {
      const archive = new Blob([bytes]);
      let reads = 0;
      archive.slice = (...range) => {
        reads += 1;
        return Blob.prototype.slice.apply(archive, range);
      };
      const items = await readZip(archive);
      assert.equal(items.length, count);
      for (const [index, { raw, error }] of items.entries()) {
        const data = bytes.slice(raw.dataOffset, raw.dataOffset + raw.compressedSize);
        assert.deepEqual({ error, extra: raw.localExtra, data }, { error: null, extra: expected[index].extra, data: expected[index].data });
      }
      assert.ok(bytes === reversed || reads < 20, `${reads} reads for ${count} entries`);
    }
  });

  test("a local header with long extra fields is read whole", async () => {
    // With its name, the first field just fits into what is read at once. The others do not.
    const entries = [1016, 1017, 65_000].map((length) => {
      const extra = new Uint8Array(randomBytes(length));
      extra.set([0x99, 0x99, (length - 4) & 0xff, (length - 4) >> 8]);
      return { name: utf8(`${length}.txt`), extra, data: utf8(`내용 ${length}`) };
    });
    const bytes = buildRawZip(entries);
    for (const [index, { raw, error }] of (await readZip(new Blob([bytes]))).entries()) {
      const data = bytes.slice(raw.dataOffset, raw.dataOffset + raw.compressedSize);
      assert.deepEqual({ error, extra: raw.localExtra, data }, { error: null, extra: entries[index].extra, data: entries[index].data });
      assert.equal(raw.localExtra.buffer.byteLength, raw.localExtra.length, "no view of a larger buffer");
    }
  });

  test("an archive whose start is cut off loses only the entries that were there", async () => {
    const plain = buildRawZip(["a", "b", "c"].map((name) => ({ name: utf8(`${name}.txt`), data: utf8(name) })));
    const items = await readZip(new Blob([plain.subarray(10)]));
    assert.deepEqual(items.map((item) => [item.path[0], item.error]), [["a.txt", "corrupt"], ["b.txt", null], ["c.txt", null]]);
  });

  test("an entry count that wrapped around at 65,536, as some writers without ZIP64 leave it, does not cut the list short", async () => {
    const archive = buildRawZip(["a", "b", "c"].map((name) => ({ name: utf8(`${name}.txt`) })));
    const view = new DataView(archive.buffer);
    for (const position of [archive.length - 14, archive.length - 12]) view.setUint16(position, 1, true);
    assert.deepEqual((await readZip(new Blob([archive]))).map((item) => item.path[0]), ["a.txt", "b.txt", "c.txt"]);
  });

  test("not a ZIP, or cut short", async () => {
    await assert.rejects(readZip(new Blob(["hello"])), (error) => error instanceof ZipReadError && error.code === "not-zip");
    await assert.rejects(readZip(new Blob([randomBytes(5000)])), (error) => error instanceof ZipReadError && error.code === "not-zip");
    const plain = buildRawZip([{ name: utf8("a.txt"), data: utf8("a") }]);
    await assert.rejects(readZip(new Blob([plain.subarray(0, plain.length - 1)])), ZipReadError);
    await assert.rejects(readZip(new Blob([plain.subarray(40)])), ZipReadError);
  });
});

describe("decodeEntryPath and repairGarbledName", () => {
  test("UTF-8 read as CP437 (the most common garbling) is put back", () => {
    const garbled = decodeCp437(utf8("한글 보고서.hwp"));
    assert.deepEqual(repairGarbledName(garbled), { name: "한글 보고서.hwp", how: "cp437-utf8" });
    const { path, pathInfo } = decodeEntryPath(utf8(garbled), 0x800, new Uint8Array(0));
    assert.deepEqual({ path, pathInfo }, { path: ["한글 보고서.hwp"], pathInfo: [{ encoding: "utf8-flag", repaired: "cp437-utf8" }] });
  });

  test("CP949 read as Latin-1 is put back", () => {
    const latin1 = String.fromCharCode(.../** @type {Uint8Array} */ (encodeCp949("과제.hwp")));
    assert.deepEqual(repairGarbledName(latin1), { name: "과제.hwp", how: "latin1-cp949" });
  });

  test("real names are left alone", () => {
    for (const name of ["Café.txt", "Ångström.pdf", "naïve résumé.docx", "한글.txt", "plain.txt", "Ελληνικά.txt", "日本語.txt"]) {
      assert.equal(repairGarbledName(name), null, name);
    }
  });

  test("a name is UTF-8 when all its bytes are, also with a U+FFFD or U+FEFF of its own", () => {
    const decode = (bytes) => decodeEntryPath(bytes, 0x800, new Uint8Array(0));
    for (const name of ["\ufffd", "\ufeff", "가\ufffd.txt", "\ufeff\ufffd😀", "\ud7ff\ue000\u{10ffff}"]) {
      const { path, pathInfo } = decode(utf8(name));
      sameSpelling(path[0], name);
      assert.equal(pathInfo[0].encoding, "utf8-flag");
    }
    // Stray, overlong, surrogate, too large and cut-off sequences. The last two also hold a real U+FFFD.
    for (const bytes of ["80", "ff", "c080", "c1bf", "e09fbf", "f08fbfbf", "eda080", "f4908080", "f5808080", "eab0", "efbf", "efbfbd80", "f09f98efbfbd"]) {
      assert.notEqual(decode(new Uint8Array(Buffer.from(bytes, "hex"))).pathInfo[0].encoding, "utf8-flag", bytes);
    }
  });

  test("a short CP949 name that happens to be valid UTF-8, without other clues", () => {
    // Find a syllable whose CP949 bytes form a two-byte UTF-8 sequence for U+0080–U+00BF.
    let syllable = "";
    for (let value = 0xac00; value <= 0xd7a3 && !syllable; value += 1) {
      const bytes = encodeCp949(String.fromCharCode(value));
      if (bytes && bytes[0] === 0xc2 && bytes[1] >= 0x80 && bytes[1] <= 0xbf) {
        syllable = String.fromCharCode(value);
      }
    }
    assert.ok(syllable, "such a syllable exists");
    const name = `${syllable}.txt`;
    sameSpelling(decodeEntryPath(/** @type {Uint8Array} */ (encodeCp949(name)), 0, new Uint8Array(0)).path[0], name);
    assert.equal(decodeEntryPath(utf8("é.txt"), 0, new Uint8Array(0), { ambiguous: "utf8" }).path[0], "é.txt", "as in a Mac-made archive");
  });
});
