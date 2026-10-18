// A minimal ZIP builder for test inputs the real writer would never produce (raw name bytes in any encoding,
// encryption flags, backslashes, broken headers). Stored entries only. Independent of src/lib/zip-write.js.
import { crc32 } from "node:zlib";

/**
 * @typedef {object} RawEntry
 * @property {Uint8Array} name
 * @property {Uint8Array} [data]
 * @property {number} [flags]
 * @property {Uint8Array} [extra]
 * @property {number} [externalAttributes]
 */

/** @param {RawEntry[]} entries @param {{ comment?: Uint8Array }} [options] */
export function buildRawZip(entries, { comment = new Uint8Array(0) } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const data = entry.data ?? new Uint8Array(0);
    const extra = entry.extra ?? new Uint8Array(0);
    const crc = crc32(data) >>> 0;
    const flags = entry.flags ?? 0;

    const local = Buffer.alloc(30 + entry.name.length + extra.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0x6000, 10); // 12:00:00
    local.writeUInt16LE((44 << 9) | (3 << 5) | 15, 12); // 2024-03-15
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(entry.name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    Buffer.from(entry.name).copy(local, 30);
    Buffer.from(extra).copy(local, 30 + entry.name.length);

    const central = Buffer.alloc(46 + entry.name.length + extra.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0x6000, 12);
    central.writeUInt16LE((44 << 9) | (3 << 5) | 15, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(entry.name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(entry.externalAttributes ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    Buffer.from(entry.name).copy(central, 46);
    Buffer.from(extra).copy(central, 46 + entry.name.length);

    locals.push(local, Buffer.from(data));
    centrals.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centrals.reduce((sum, record) => sum + record.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end, Buffer.from(comment)]));
}

/** The Info-ZIP Unicode Path extra field for a name stored as `stored`. @param {Uint8Array} stored @param {string} name */
export function unicodePathExtra(stored, name) {
  const utf8 = Buffer.from(name, "utf8");
  const field = Buffer.alloc(9 + utf8.length);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + utf8.length, 2);
  field.writeUInt8(1, 4);
  field.writeUInt32LE(crc32(stored) >>> 0, 5);
  utf8.copy(field, 9);
  return new Uint8Array(field);
}
