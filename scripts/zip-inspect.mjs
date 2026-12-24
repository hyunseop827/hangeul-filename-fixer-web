#!/usr/bin/env node
// A strict ZIP checker for the archives this site writes. It is written apart from src/lib/zip-write.js and
// zip-read.js (it shares only the CP949 table, which test/cp949.test.js checks against Python's codec; CRCs come from
// zlib), so a mistake in the writer is not repeated here.
//
//   node scripts/zip-inspect.mjs fixed-files.zip              # UTF-8 archive
//   node scripts/zip-inspect.mjs fixed-files-cp949.zip --cp949
//   node scripts/zip-inspect.mjs fixed-files.zip --json       # the full report
//
// Exit status 0 when every check passes, 1 otherwise.
//
// What is checked, for every entry:
// - the end record, the ZIP64 records when present, and that local headers, data and the central directory follow
//   each other without gaps or overlaps;
// - that the local header agrees with the central record (version, flags, method, time, CRC, sizes, name bytes);
// - the CRC-32 of the data (stored entries, and deflated ones through zlib);
// - UTF-8 archive: bit 11 is set, the name is valid UTF-8 and NFC;
//   CP949 archive: bit 11 is clear, the entry says it was made on MS-DOS, and the name decodes as CP949;
// - every path segment is a valid Windows name (no < > : " / \ | ? * or control characters, no device name, no
//   trailing dot or space), folders end with "/", no two paths are the same for Windows (letter case ignored), and
//   no path is absolute or climbs with "..".
import { readFileSync, realpathSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { decodeCp949 } from "../src/lib/cp949.js";

// ignoreBOM: a name that begins with U+FEFF is reported with it.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const deviceNames = new Set(["CON", "PRN", "AUX", "NUL"]);
for (const suffix of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "\u00b9", "\u00b2", "\u00b3"]) {
  deviceNames.add(`COM${suffix}`);
  deviceNames.add(`LPT${suffix}`);
}

/**
 * @typedef {object} InspectedEntry
 * @property {string} name            decoded with the archive's encoding
 * @property {number[]} nameBytes
 * @property {number} flags
 * @property {number} method
 * @property {boolean} isDirectory
 * @property {number} compressedSize
 * @property {number} uncompressedSize
 * @property {number} crc32
 * @property {{ year: number, month: number, day: number, hour: number, minute: number, second: number }} dosTime
 * @property {number | null} unixTime  seconds, from the "UT" extra field (signed: negative before 1970)
 * @property {number} versionMadeBy
 * @property {number} externalAttributes
 * @property {boolean} zip64
 * @property {Uint8Array} data        the uncompressed data (stored and deflated entries)
 */

/**
 * @param {Uint8Array} bytes
 * @param {{ encoding?: "utf8" | "cp949" }} [options]
 * @returns {{ ok: boolean, errors: string[], entries: InspectedEntry[], zip64: boolean }}
 */
export function inspectZip(bytes, { encoding = "utf8" } = {}) {
  const errors = [];
  /** @type {InspectedEntry[]} */
  const entries = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = (message) => errors.push(message);
  const u16 = (at) => view.getUint16(at, true);
  const u32 = (at) => view.getUint32(at, true);
  const u64 = (at) => u32(at) + u32(at + 4) * 2 ** 32;

  // This site writes no archive comment, so the end record is the last 22 bytes.
  const end = bytes.length - 22;
  if (end < 0 || u32(end) !== 0x06054b50) {
    return { ok: false, errors: ["no end of central directory record in the last 22 bytes"], entries, zip64: false };
  }
  if (u16(end + 20) !== 0) fail("the archive has a comment");
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0) fail("disk numbers are not 0");

  let count = u16(end + 10);
  let centralSize = u32(end + 12);
  let centralOffset = u32(end + 16);
  let centralEnd = end;
  let zip64 = false;

  if (end >= 20 && u32(end - 20) === 0x07064b50) {
    zip64 = true;
    const record = u64(end - 12);
    if (u32(end - 16) !== 0 || u32(end - 4) !== 1) fail("the ZIP64 locator names another disk");
    if (record + 56 !== end - 20 || u32(record) !== 0x06064b50) {
      fail("the ZIP64 end record is not right before its locator");
    } else {
      if (u64(record + 4) !== 44) fail("the ZIP64 end record has an unexpected size");
      if (u64(record + 24) !== u64(record + 32)) fail("ZIP64 entry counts disagree");
      if (u16(end + 10) !== 0xffff && u16(end + 10) !== u64(record + 32)) fail("entry counts disagree");
      count = u64(record + 32);
      centralSize = u64(record + 40);
      centralOffset = u64(record + 48);
      centralEnd = record;
    }
  } else if (u16(end + 8) !== u16(end + 10)) {
    fail("entry counts disagree");
  }
  if (centralOffset + centralSize !== centralEnd) fail("the central directory does not end where the end record starts");

  let position = centralOffset;
  let expectedLocal = 0;
  const seenPaths = new Map();

  for (let index = 0; index < count; index += 1) {
    const label = `entry ${index + 1}`;
    if (position + 46 > centralEnd || u32(position) !== 0x02014b50) {
      fail(`${label}: no central directory record at ${position}`);
      break;
    }

    const versionMadeBy = u16(position + 4);
    const versionNeeded = u16(position + 6);
    const flags = u16(position + 8);
    const method = u16(position + 10);
    const time = u16(position + 12);
    const date = u16(position + 14);
    const crc = u32(position + 16);
    let compressedSize = u32(position + 20);
    let uncompressedSize = u32(position + 24);
    const nameLength = u16(position + 28);
    const extraLength = u16(position + 30);
    const commentLength = u16(position + 32);
    const externalAttributes = u32(position + 38);
    let localOffset = u32(position + 42);
    const nameBytes = bytes.subarray(position + 46, position + 46 + nameLength);
    const extra = bytes.subarray(position + 46 + nameLength, position + 46 + nameLength + extraLength);
    if (commentLength !== 0) fail(`${label}: has a comment`);
    if (u16(position + 34) !== 0) fail(`${label}: disk number is not 0`);

    const fields = extraFields(extra, `${label} (central)`, fail);
    const central64 = fields.get(0x0001);
    let entryZip64 = false;
    if (central64) {
      entryZip64 = true;
      const values = [];
      for (let at = 0; at + 8 <= central64.length; at += 8) {
        values.push(Number(new DataView(central64.buffer, central64.byteOffset + at, 8).getBigUint64(0, true)));
      }
      if (uncompressedSize === 0xffffffff) uncompressedSize = values.shift() ?? NaN;
      if (compressedSize === 0xffffffff) compressedSize = values.shift() ?? NaN;
      if (localOffset === 0xffffffff) localOffset = values.shift() ?? NaN;
      if (values.length > 0) fail(`${label}: the ZIP64 field has values no header field asks for`);
    } else if ([compressedSize, uncompressedSize, localOffset].includes(0xffffffff)) {
      fail(`${label}: a field is 0xFFFFFFFF without a ZIP64 field`);
    }
    if (entryZip64 && (versionNeeded & 0xff) < 45) fail(`${label}: ZIP64 needs version 4.5`);

    // The name.
    let name = "";
    if (encoding === "utf8") {
      if (!(flags & 0x800)) fail(`${label}: bit 11 (UTF-8) is not set`);
      try {
        name = utf8.decode(nameBytes);
      } catch {
        fail(`${label}: the name is not valid UTF-8`);
      }
      if (name !== name.normalize("NFC")) fail(`${label}: "${name}" is not NFC`);
    } else {
      if (flags & 0x800) fail(`${label}: bit 11 (UTF-8) is set in a CP949 archive`);
      // 7-Zip reads unflagged names of Unix-made entries as UTF-8; only DOS and NTFS ones get the code page.
      if (versionMadeBy >> 8 !== 0) fail(`${label}: a CP949 entry must say it was made on MS-DOS (host 0)`);
      const decoded = decodeCp949(nameBytes);
      if (decoded === null) {
        fail(`${label}: the name is not valid CP949`);
      } else {
        name = decoded;
      }
    }
    const isDirectory = name.endsWith("/");
    checkPath(name, label, fail);
    const key = [...name.replace(/\/$/, "")].map(upcase).join("");
    if (seenPaths.has(key)) fail(`${label}: "${name}" is the same path for Windows as "${seenPaths.get(key)}"`);
    seenPaths.set(key, name);

    // The local header.
    if (localOffset !== expectedLocal) fail(`${label}: the local header is at ${localOffset}, expected ${expectedLocal}`);
    let data = new Uint8Array(0);
    if (localOffset + 30 > centralOffset || u32(localOffset) !== 0x04034b50) {
      fail(`${label}: no local header at ${localOffset}`);
    } else {
      const localNameLength = u16(localOffset + 26);
      const localExtraLength = u16(localOffset + 28);
      const localName = bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength);
      const localExtra = bytes.subarray(localOffset + 30 + localNameLength, localOffset + 30 + localNameLength + localExtraLength);
      const localFields = extraFields(localExtra, `${label} (local)`, fail);
      let localCompressed = u32(localOffset + 18);
      let localUncompressed = u32(localOffset + 22);
      const local64 = localFields.get(0x0001);
      if (local64) {
        if (local64.length !== 16) fail(`${label}: the local ZIP64 field must hold both sizes`);
        const local64View = new DataView(local64.buffer, local64.byteOffset, local64.byteLength);
        if (localUncompressed === 0xffffffff) localUncompressed = Number(local64View.getBigUint64(0, true));
        if (localCompressed === 0xffffffff) localCompressed = Number(local64View.getBigUint64(8, true));
      }

      if (u16(localOffset + 4) !== versionNeeded) fail(`${label}: version needed differs between headers`);
      if (u16(localOffset + 6) !== flags) fail(`${label}: flags differ between headers`);
      if (flags & 0x8) fail(`${label}: uses a data descriptor`);
      if (flags & 0x1) fail(`${label}: is encrypted`);
      if (u16(localOffset + 8) !== method) fail(`${label}: method differs between headers`);
      if (u16(localOffset + 10) !== time || u16(localOffset + 12) !== date) fail(`${label}: time differs between headers`);
      if (u32(localOffset + 14) !== crc) fail(`${label}: CRC differs between headers`);
      if (localCompressed !== compressedSize || localUncompressed !== uncompressedSize) fail(`${label}: sizes differ between headers`);
      if (!equalBytes(localName, nameBytes)) fail(`${label}: name bytes differ between headers`);

      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > centralOffset) {
        fail(`${label}: the data runs into the central directory`);
      } else {
        const stored = bytes.subarray(dataStart, dataEnd);
        if (method === 0) {
          data = stored;
          if (compressedSize !== uncompressedSize) fail(`${label}: stored, but the sizes differ`);
        } else if (method === 8) {
          try {
            data = new Uint8Array(inflateRawSync(stored));
          } catch {
            fail(`${label}: the deflated data does not inflate`);
          }
        }
        if ((method === 0 || method === 8) && (data.length !== uncompressedSize || crc32(data) !== crc)) {
          fail(`${label}: the data does not match its size and CRC`);
        }
      }
      expectedLocal = dataEnd;
    }
    if (isDirectory && (uncompressedSize !== 0 || compressedSize !== 0)) fail(`${label}: a folder with data`);

    const timestamp = fields.get(0x5455);
    entries.push({
      name,
      nameBytes: [...nameBytes],
      flags,
      method,
      isDirectory,
      compressedSize,
      uncompressedSize,
      crc32: crc,
      dosTime: {
        year: 1980 + (date >> 9),
        month: (date >> 5) & 0x0f,
        day: date & 0x1f,
        hour: time >> 11,
        minute: (time >> 5) & 0x3f,
        second: (time & 0x1f) * 2
      },
      unixTime: timestamp && timestamp.length >= 5 && timestamp[0] & 1 ? new DataView(timestamp.buffer, timestamp.byteOffset + 1, 4).getInt32(0, true) : null,
      versionMadeBy,
      externalAttributes,
      zip64: entryZip64,
      data
    });
    position += 46 + nameLength + extraLength + commentLength;
  }

  if (expectedLocal !== centralOffset) fail(`the last entry ends at ${expectedLocal}, the central directory starts at ${centralOffset}`);
  if (position !== centralEnd) fail("the central directory has bytes after its last record");

  // Every folder an entry sits in has an entry of its own.
  const folders = new Set(entries.filter((entry) => entry.isDirectory).map((entry) => entry.name));
  for (const entry of entries) {
    const parts = entry.name.replace(/\/$/, "").split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = `${parts.slice(0, depth).join("/")}/`;
      if (!folders.has(folder)) fail(`"${entry.name}" is in "${folder}", which has no entry`);
    }
  }

  return { ok: errors.length === 0, errors, entries, zip64 };
}

/**
 * One character as NTFS compares it: its simple upper case. JavaScript only has the full mapping, so a character
 * whose upper case is longer is compared by its lower case when that is one character (ᾳ and ᾼ are the same name).
 * @param {string} character
 */
function upcase(character) {
  const upper = character.toUpperCase();
  if ([...upper].length === 1) return upper;
  const lower = character.toLowerCase();
  return [...lower].length === 1 ? lower : character;
}

/** @param {string} name @param {string} label @param {(message: string) => void} fail */
function checkPath(name, label, fail) {
  if (name.length === 0) {
    fail(`${label}: empty name`);
    return;
  }
  const segments = name.replace(/\/$/, "").split("/");
  for (const segment of segments) {
    if (segment === "" ) fail(`${label}: "${name}" has an empty segment or starts with "/"`);
    else if (segment === "." || segment === "..") fail(`${label}: "${name}" has a "${segment}" segment`);
    else {
      if (/[<>:"\\|?*\u0000-\u001f]/.test(segment)) fail(`${label}: "${segment}" has a character Windows forbids`);
      if (/[. ]$/.test(segment)) fail(`${label}: "${segment}" ends with a dot or a space`);
      const device = segment.split(".")[0].replace(/ +$/, "").toUpperCase();
      if (deviceNames.has(device)) fail(`${label}: "${segment}" is a Windows device name`);
    }
  }
}

/** @param {Uint8Array} extra @param {string} label @param {(message: string) => void} fail */
function extraFields(extra, label, fail) {
  /** @type {Map<number, Uint8Array>} */
  const fields = new Map();
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let position = 0;
  while (position + 4 <= extra.length) {
    const id = view.getUint16(position, true);
    const size = view.getUint16(position + 2, true);
    if (position + 4 + size > extra.length) {
      fail(`${label}: extra field 0x${id.toString(16)} runs past the end`);
      return fields;
    }
    if (fields.has(id)) fail(`${label}: extra field 0x${id.toString(16)} appears twice`);
    fields.set(id, extra.subarray(position + 4, position + 4 + size));
    position += 4 + size;
  }
  if (position !== extra.length) fail(`${label}: stray bytes after the extra fields`);
  return fields;
}

/** @param {Uint8Array} a @param {Uint8Array} b */
function equalBytes(a, b) {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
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
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith("--"));
  if (!file) {
    console.error("usage: node scripts/zip-inspect.mjs <file.zip> [--cp949] [--json]");
    process.exit(2);
  }
  const report = inspectZip(new Uint8Array(readFileSync(file)), { encoding: args.includes("--cp949") ? "cp949" : "utf8" });
  if (args.includes("--json")) {
    console.log(JSON.stringify({ ...report, entries: report.entries.map(({ data, ...entry }) => entry) }, null, 2));
  } else {
    for (const entry of report.entries) {
      console.log(`${entry.isDirectory ? "dir " : "file"}  ${entry.name}  (${entry.uncompressedSize} bytes, flags 0x${entry.flags.toString(16)})`);
    }
    console.log(report.ok ? `OK: ${report.entries.length} entries` : `FAILED:\n  ${report.errors.join("\n  ")}`);
  }
  process.exit(report.ok ? 0 : 1);
}
