// Writes a ZIP archive as a Blob made of parts: each local header is a small Uint8Array, and each file's data is the
// user's File itself (or a slice of a dropped ZIP), so large files are not copied into memory. Only the CRC-32 of new
// files is computed, by streaming them once. Data of up to 64 KB goes in as bytes, 64 MB of it at most (see
// smallDataReader).
//
// New files are stored, not compressed: what people attach (PDF, HWP, Office, images, ZIP) is compressed already,
// and storing keeps a few hundred MB fast. Entries from a dropped ZIP keep their compressed bytes, method, CRC,
// times and (except in the "cp949" archive) attributes; only the name is new.
//
// Names: "utf8" writes UTF-8 with general purpose bit 11 on every entry; "cp949" writes CP949 bytes with bit 11 off,
// for legacy Windows that ignores the flag. Its entries also say they were made on MS-DOS: 7-Zip reads an
// unflagged name from a Unix-made entry as UTF-8 and only uses the Windows code page for DOS and NTFS ones. ZIP64
// records are added only when a size, an offset or the entry count needs them (or always, with zip64: "always").
import { blobCrc32, crc32 } from "./crc32.js";
import { bytesAt, bytesOf, extraFields, max16, max32, stretchLength, stretchReader, utf8Flag, windowsHosts } from "./zip-format.js";

const versionMadeByUnix = (3 << 8) | 20;
const versionMadeByDos = (0 << 8) | 20;
const fileMode = 0o100644;
const directoryMode = 0o040755;
const dosReadOnlyAttribute = 0x01;
const dosDirectoryAttribute = 0x10;
const dosArchiveAttribute = 0x20;

/** The ZIP64 sizes, the Unicode name and the Unicode comment: they describe the old header, and so are not copied. */
const staleExtraFields = new Set([0x0001, 0x7075, 0x6375]);

/** How many entries have their small data read at a time. */
const readAhead = 16;

/**
 * @typedef {object} RawZipData  An entry of another ZIP, copied as it is apart from its name.
 * @property {Blob} archive
 * @property {number} dataOffset          where the compressed data starts in `archive`
 * @property {number} compressedSize
 * @property {number} uncompressedSize
 * @property {number} crc32
 * @property {number} method
 * @property {number} flags
 * @property {number} versionNeeded
 * @property {number} versionMadeBy
 * @property {number} internalAttributes
 * @property {number} externalAttributes
 * @property {number} dosTime
 * @property {number} dosDate
 * @property {Uint8Array} localExtra
 * @property {Uint8Array} centralExtra
 */

/**
 * @typedef {object} ZipEntry
 * @property {string} name             "/"-separated path; a folder ends with "/"
 * @property {number} [lastModified]   milliseconds since 1970 (new files and folders)
 * @property {Blob} [blob]             the data of a new file
 * @property {RawZipData} [raw]        an entry copied from another ZIP
 */

/**
 * @typedef {object} ZipOptions
 * @property {"utf8" | "cp949"} [encoding]
 * @property {"auto" | "always"} [zip64]
 * @property {AbortSignal} [signal]
 * @property {(progress: { doneBytes: number, totalBytes: number }) => void} [onProgress]  while CRCs are computed
 * @property {number} [memoryLimit]  how many bytes of small data are held in memory at most (64 MB)
 */

/** A file or an entry of a dropped ZIP could not be read (moved, changed or locked since it was added, or damaged). */
export class ZipReadFileError extends Error {
  /** @param {string} name of the file or entry, or of the ZIP if that is what cannot be read @param {unknown} cause */
  constructor(name, cause) {
    super(`Could not read ${name}`, { cause });
    this.entryName = name;
  }
}

export class ZipNameError extends Error {
  /** @param {string} name */
  constructor(name) {
    super(`This name has no CP949 spelling: ${name}`);
  }
}

/**
 * @param {ZipEntry[]} entries in the order they are written; folders should come before their contents
 * @param {ZipOptions} [options]
 * @returns {Promise<Blob>}
 */
export async function createZip(entries, { encoding = "utf8", zip64 = "auto", signal, onProgress, memoryLimit = 64 * 1024 * 1024 } = {}) {
  const totalBytes = entries.reduce((sum, entry) => sum + (entry.raw || !entry.blob ? 0 : entry.blob.size), 0);
  let doneBytes = 0;
  onProgress?.({ doneBytes, totalBytes });

  /** @type {BlobPart[]} */
  const parts = [];
  /** @type {Uint8Array[]} */
  const centralRecords = [];
  /** @type {Set<Blob>} */
  const slicedArchives = new Set();
  let offset = 0;
  // The CP949 table is loaded only for the CP949 archive.
  const encodeText = encoding === "cp949" ? (await import("./cp949.js")).encodeCp949 : (text) => new TextEncoder().encode(text);

  const nextSmallData = smallDataReader(entries, memoryLimit);
  for (const entry of entries) {
    signal?.throwIfAborted();
    const nameBytes = encodeName(entry.name, encodeText);
    const isDirectory = entry.name.endsWith("/");
    const bytes = await nextSmallData();
    const fields = entry.raw
      ? rawFields(entry.raw, isDirectory, bytes)
      : await newFields(entry, isDirectory, bytes, {
          signal,
          onBytes: (count) => {
            doneBytes += count;
            onProgress?.({ doneBytes, totalBytes });
          }
        });

    if (encoding === "cp949") {
      Object.assign(fields, dosMadeBy(fields.versionMadeBy, fields.externalAttributes, isDirectory));
    }

    const needsZip64 =
      zip64 === "always" || fields.compressedSize >= max32 || fields.uncompressedSize >= max32 || offset >= max32;
    const values = {
      name: entry.name,
      nameBytes,
      fields,
      needsZip64,
      versionNeeded: needsZip64 ? Math.max(45, fields.versionNeeded) : fields.versionNeeded,
      flags: (fields.flags & ~utf8Flag) | (encoding === "utf8" ? utf8Flag : 0)
    };
    const local = localHeader(values);
    parts.push(local);
    if (fields.data) {
      parts.push(fields.data);
    }
    if (entry.raw && fields.data && !bytes) {
      slicedArchives.add(entry.raw.archive);
    }
    centralRecords.push(centralRecord(values, offset));
    offset += local.length + fields.compressedSize;
  }

  // The browser reads a slice only when it saves the archive, after the page has said that it is done. If a ZIP has
  // changed or lost its end since it was added, that has to come out before.
  for (const archive of slicedArchives) {
    try {
      await bytesAt(archive, archive.size - 1, 1);
    } catch (error) {
      throw new ZipReadFileError(/** @type {File} */ (archive).name, error);
    }
  }

  const centralSize = centralRecords.reduce((sum, record) => sum + record.length, 0);
  const end = endRecords(entries.length, offset, centralSize, zip64 === "always");
  return new Blob([...parts, ...centralRecords, ...end], { type: "application/zip" });
}

/**
 * @typedef {object} HeaderValues  What an entry's local header and central record are written from.
 * @property {string} name
 * @property {Uint8Array} nameBytes
 * @property {ReturnType<typeof rawFields>} fields
 * @property {boolean} needsZip64      the sizes and the offset go into a ZIP64 extra field
 * @property {number} versionNeeded
 * @property {number} flags
 */

/** The header in front of an entry's data. @param {HeaderValues} values */
function localHeader({ name, nameBytes, fields, needsZip64, versionNeeded, flags }) {
  const extra = needsZip64 ? concat([zip64Extra([fields.uncompressedSize, fields.compressedSize]), fields.localExtra]) : fields.localExtra;
  const header = new Uint8Array(30 + nameBytes.length + extra.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, versionNeeded, true);
  view.setUint16(6, flags, true);
  view.setUint16(8, fields.method, true);
  view.setUint16(10, fields.dosTime, true);
  view.setUint16(12, fields.dosDate, true);
  view.setUint32(14, fields.crc32, true);
  view.setUint32(18, needsZip64 ? max32 : fields.compressedSize, true);
  view.setUint32(22, needsZip64 ? max32 : fields.uncompressedSize, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, checkedLength(extra.length, name), true);
  header.set(nameBytes, 30);
  header.set(extra, 30 + nameBytes.length);
  return header;
}

/** The entry's record in the central directory. @param {HeaderValues} values @param {number} offset of its local header */
function centralRecord({ name, nameBytes, fields, needsZip64, versionNeeded, flags }, offset) {
  const extra = needsZip64
    ? concat([zip64Extra([fields.uncompressedSize, fields.compressedSize, offset]), fields.centralExtra])
    : fields.centralExtra;
  const record = new Uint8Array(46 + nameBytes.length + extra.length);
  const view = new DataView(record.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, fields.versionMadeBy, true);
  view.setUint16(6, versionNeeded, true);
  view.setUint16(8, flags, true);
  view.setUint16(10, fields.method, true);
  view.setUint16(12, fields.dosTime, true);
  view.setUint16(14, fields.dosDate, true);
  view.setUint32(16, fields.crc32, true);
  view.setUint32(20, needsZip64 ? max32 : fields.compressedSize, true);
  view.setUint32(24, needsZip64 ? max32 : fields.uncompressedSize, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint16(30, checkedLength(extra.length, name), true);
  view.setUint16(32, 0, true); // comment length
  view.setUint16(34, 0, true); // disk number
  view.setUint16(36, fields.internalAttributes, true);
  view.setUint32(38, fields.externalAttributes, true);
  view.setUint32(42, needsZip64 ? max32 : offset, true);
  record.set(nameBytes, 46);
  record.set(extra, 46 + nameBytes.length);
  return record;
}

/**
 * The end of the archive: the end of central directory record, after a ZIP64 one and its locator when needed.
 * @param {number} count @param {number} centralOffset @param {number} centralSize @param {boolean} alwaysZip64
 * @returns {Uint8Array[]}
 */
function endRecords(count, centralOffset, centralSize, alwaysZip64) {
  const needsZip64 = alwaysZip64 || count > max16 || centralSize >= max32 || centralOffset >= max32;
  /** @type {Uint8Array[]} */
  const records = [];
  if (needsZip64) {
    const record = new Uint8Array(56 + 20);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x06064b50, true);
    setUint64(view, 4, 44);
    view.setUint16(12, (3 << 8) | 45, true);
    view.setUint16(14, 45, true);
    view.setUint32(16, 0, true);
    view.setUint32(20, 0, true);
    setUint64(view, 24, count);
    setUint64(view, 32, count);
    setUint64(view, 40, centralSize);
    setUint64(view, 48, centralOffset);
    // Locator
    view.setUint32(56, 0x07064b50, true);
    view.setUint32(60, 0, true);
    setUint64(view, 64, centralOffset + centralSize);
    view.setUint32(72, 1, true);
    records.push(record);
  }

  const record = new Uint8Array(22);
  const view = new DataView(record.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, needsZip64 ? max16 : count, true);
  view.setUint16(10, needsZip64 ? max16 : count, true);
  view.setUint32(12, needsZip64 ? max32 : centralSize, true);
  view.setUint32(16, needsZip64 ? max32 : centralOffset, true);
  view.setUint16(20, 0, true);
  records.push(record);
  return records;
}

/**
 * @param {string} name
 * @param {(text: string) => Uint8Array | null} encodeText
 */
function encodeName(name, encodeText) {
  const bytes = encodeText(name);
  if (!bytes) {
    throw new ZipNameError(name);
  }
  checkedLength(bytes.length, name);
  return bytes;
}

/**
 * Reads small data, up to a stretch an entry, to go into the archive as bytes. Left as files or slices, each would cost
 * the browser a call when it is read and another when the archive is saved, and with thousands of them nearly all of
 * the time goes into these calls. It reads ahead of the loop that writes the entries, several entries at a time.
 * @param {ZipEntry[]} entries
 * @param {number} memoryLimit
 * @returns {() => Promise<Uint8Array | null>}  called for each entry in turn: its data, or null when it has none or it
 *   stays a file or a slice (larger data, and what is beyond the limit)
 */
function smallDataReader(entries, memoryLimit) {
  let roomLeft = memoryLimit;
  /** @type {Blob | undefined} */
  let archive;
  /** @type {ReturnType<typeof stretchReader>} */
  let readPiece;

  /** @param {ZipEntry} entry @returns {Promise<Uint8Array | null>} */
  const read = async ({ name, blob, raw }) => {
    // Up to its first await this runs in the order of the entries, which roomLeft and readPiece rely on.
    const size = raw ? raw.compressedSize : blob?.size ?? 0;
    if (name.endsWith("/") || size === 0 || size > Math.min(stretchLength, roomLeft)) {
      return null;
    }
    roomLeft -= size;
    try {
      if (!raw) {
        return await bytesOf(blob);
      }
      if (raw.archive !== archive) {
        archive = raw.archive;
        readPiece = stretchReader(archive);
      }
      return (await readPiece(raw.dataOffset, size)).slice();
    } catch (error) {
      throw new ZipReadFileError(/** @type {File | undefined} */ (raw?.archive)?.name ?? name, error);
    }
  };

  let next = 0;
  /** @type {Array<Promise<Uint8Array | null>>} */
  const ahead = [];
  return () => {
    for (; next < entries.length && ahead.length < readAhead; next += 1) {
      const reading = read(entries[next]);
      // An error is thrown when the entry's turn comes, if it comes at all.
      reading.catch(() => {});
      ahead.push(reading);
    }
    return ahead.shift();
  };
}

/**
 * @param {ZipEntry} entry
 * @param {boolean} isDirectory
 * @param {Uint8Array | null} bytes  the data, if it is small
 * @param {{ signal?: AbortSignal, onBytes: (count: number) => void }} reading
 */
async function newFields(entry, isDirectory, bytes, reading) {
  const lastModified = entry.lastModified ?? Date.now();
  const { dosTime, dosDate } = toDosDateTime(lastModified);
  const timestamp = extendedTimestamp(lastModified);
  const blob = isDirectory ? undefined : entry.blob ?? new Blob([]);
  const size = blob?.size ?? 0;

  let crc = 0;
  if (bytes) {
    crc = crc32(bytes);
    reading.onBytes(size);
  } else if (blob) {
    try {
      crc = await blobCrc32(blob, reading);
    } catch (error) {
      // Browsers report an unreadable file differently (NotReadableError, or a TypeError "network error").
      if (/** @type {{ name?: string }} */ (error)?.name === "AbortError") {
        throw error;
      }
      throw new ZipReadFileError(entry.name, error);
    }
  }

  return {
    data: bytes ?? blob,
    crc32: crc,
    compressedSize: size,
    uncompressedSize: size,
    method: 0,
    flags: 0,
    versionNeeded: 20,
    versionMadeBy: versionMadeByUnix,
    internalAttributes: 0,
    externalAttributes: isDirectory ? directoryMode * 0x10000 + dosDirectoryAttribute : fileMode * 0x10000,
    dosTime,
    dosDate,
    localExtra: timestamp,
    centralExtra: timestamp
  };
}

/**
 * @param {RawZipData} raw
 * @param {boolean} isDirectory
 * @param {Uint8Array | null} bytes  the data, if it is small
 */
function rawFields(raw, isDirectory, bytes) {
  // A folder has no data to decrypt, so an encryption flag on one does not matter.
  if (raw.flags & 1 && !isDirectory) {
    throw new Error("Encrypted entries cannot be copied");
  }

  return {
    data: bytes ?? (isDirectory || raw.compressedSize === 0 ? undefined : raw.archive.slice(raw.dataOffset, raw.dataOffset + raw.compressedSize)),
    crc32: isDirectory ? 0 : raw.crc32,
    compressedSize: isDirectory ? 0 : raw.compressedSize,
    uncompressedSize: isDirectory ? 0 : raw.uncompressedSize,
    // A folder has no data, so it is stored (Java writes folders "deflated", which zero bytes are not).
    method: isDirectory ? 0 : raw.method,
    // Bits 1–2 describe the compression and stay. The sizes are now in the headers, so no data descriptor (bit 3).
    flags: isDirectory ? 0 : raw.flags & 0b110,
    versionNeeded: Math.max(20, raw.versionNeeded & 0xff),
    versionMadeBy: raw.versionMadeBy,
    internalAttributes: raw.internalAttributes,
    externalAttributes: raw.externalAttributes,
    dosTime: raw.dosTime,
    dosDate: raw.dosDate,
    localExtra: keepExtraFields(raw.localExtra),
    centralExtra: keepExtraFields(raw.centralExtra)
  };
}

/**
 * "Made by MS-DOS" with DOS attributes, for the CP949 archive. A Unix mode keeps only what DOS can say: a folder, and a
 * file without the owner's write permission is read-only.
 * @param {number} versionMadeBy @param {number} externalAttributes @param {boolean} isDirectory
 */
function dosMadeBy(versionMadeBy, externalAttributes, isDirectory) {
  const host = versionMadeBy >> 8;
  let attributes;
  if (windowsHosts.has(host)) {
    attributes = externalAttributes & 0xff;
  } else if (isDirectory) {
    attributes = dosDirectoryAttribute;
  } else {
    const mode = externalAttributes >>> 16;
    attributes = dosArchiveAttribute | (mode !== 0 && (mode & 0o200) === 0 ? dosReadOnlyAttribute : 0);
  }
  if (isDirectory) {
    attributes |= dosDirectoryAttribute;
  }
  return { versionMadeBy: versionMadeByDos, externalAttributes: attributes };
}

/**
 * MS-DOS date and time in local time, as every ZIP tool writes them (two-second steps, 1980–2107).
 * @param {number} milliseconds
 */
export function toDosDateTime(milliseconds) {
  const date = new Date(milliseconds);
  const year = date.getFullYear();
  if (Number.isNaN(year) || year < 1980) {
    return { dosTime: 0, dosDate: (1 << 5) | 1 };
  }
  if (year > 2107) {
    return { dosTime: (23 << 11) | (59 << 5) | 29, dosDate: (127 << 9) | (12 << 5) | 31 };
  }

  return {
    dosTime: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    dosDate: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

/**
 * The "UT" extra field (0x5455) with the modification time in UTC seconds, which keeps the time exact to the second
 * and independent of time zones for the tools that read it.
 * @param {number} milliseconds
 */
function extendedTimestamp(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  if (!(seconds >= 0 && seconds <= 0x7fffffff)) {
    return new Uint8Array(0);
  }

  const field = new Uint8Array(9);
  const view = new DataView(field.buffer);
  view.setUint16(0, 0x5455, true);
  view.setUint16(2, 5, true);
  view.setUint8(4, 1);
  view.setUint32(5, seconds, true);
  return field;
}

/**
 * Copies the well-formed extra fields of a source entry, without the stale ones.
 * @param {Uint8Array} extra
 */
function keepExtraFields(extra) {
  const kept = extraFields(extra, (id) => !staleExtraFields.has(id));
  return concat(Array.from(kept, ({ bytes }) => bytes));
}

/** @param {number[]} values */
function zip64Extra(values) {
  const field = new Uint8Array(4 + values.length * 8);
  const view = new DataView(field.buffer);
  view.setUint16(0, 0x0001, true);
  view.setUint16(2, values.length * 8, true);
  values.forEach((value, index) => setUint64(view, 4 + index * 8, value));
  return field;
}

/** @param {DataView} view @param {number} position @param {number} value */
function setUint64(view, position, value) {
  view.setUint32(position, value % 0x100000000, true);
  view.setUint32(position + 4, Math.floor(value / 0x100000000), true);
}

/** @param {Uint8Array[]} arrays */
function concat(arrays) {
  const result = new Uint8Array(arrays.reduce((sum, array) => sum + array.length, 0));
  let position = 0;
  for (const array of arrays) {
    result.set(array, position);
    position += array.length;
  }
  return result;
}

/** @param {number} length @param {string} name */
function checkedLength(length, name) {
  if (length > max16) {
    throw new Error(`ZIP header field too long for ${name}`);
  }
  return length;
}
