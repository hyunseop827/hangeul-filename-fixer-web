// Lists the entries of a dropped ZIP without decompressing anything: the central directory and each local header are
// read with Blob.slice, so even a large archive costs only a few small reads per entry. The compressed data is later
// copied as it is into the new archive (see zip-write.js).
import { decodeEntryName } from "./zip-names.js";

const max16 = 0xffff;
const max32 = 0xffffffff;

export class ZipReadError extends Error {
  /** @param {"not-zip" | "multi-disk" | "corrupt"} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * @typedef {object} ZipItem  An entry of a dropped ZIP, in the shape plan.js takes.
 * @property {string[]} path                 the decoded name, split at "/" and "\"
 * @property {boolean} isDirectory
 * @property {number} size                   uncompressed size
 * @property {number | undefined} lastModified
 * @property {import("./zip-write.js").RawZipData} raw
 * @property {import("./zip-names.js").DecodedName} decodedName
 * @property {"encrypted" | "corrupt" | null} error
 */

/**
 * @param {Blob} archive
 * @returns {Promise<ZipItem[]>}
 */
export async function readZip(archive) {
  const { entryCount, centralOffset, centralSize, shift } = await readEnd(archive);
  const central = await bytesAt(archive, centralOffset, centralSize);
  const view = new DataView(central.buffer, central.byteOffset, central.byteLength);
  /** @type {ZipItem[]} */
  const items = [];

  let position = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (position + 46 > central.length || view.getUint32(position, true) !== 0x02014b50) {
      throw new ZipReadError("corrupt", "The central directory is damaged");
    }

    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    const recordEnd = position + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > central.length) {
      throw new ZipReadError("corrupt", "The central directory is damaged");
    }

    const nameBytes = central.slice(position + 46, position + 46 + nameLength);
    const centralExtra = central.slice(position + 46 + nameLength, position + 46 + nameLength + extraLength);
    const flags = view.getUint16(position + 8, true);
    let compressedSize = view.getUint32(position + 20, true);
    let uncompressedSize = view.getUint32(position + 24, true);
    let localOffset = view.getUint32(position + 42, true);

    // ZIP64: the fields that are 0xFFFFFFFF follow in this order.
    const zip64 = findExtraField(centralExtra, 0x0001);
    if (zip64) {
      const zip64View = new DataView(zip64.buffer, zip64.byteOffset, zip64.byteLength);
      let field = 0;
      const next = () => {
        if (field + 8 > zip64.length) {
          throw new ZipReadError("corrupt", "A ZIP64 field is too short");
        }
        const value = readUint64(zip64View, field);
        field += 8;
        return value;
      };
      if (uncompressedSize === max32) uncompressedSize = next();
      if (compressedSize === max32) compressedSize = next();
      if (localOffset === max32) localOffset = next();
    }

    const decodedName = decodeEntryName(nameBytes, flags, centralExtra);
    const externalAttributes = view.getUint32(position + 38, true);
    const isDirectory = /[/\\]$/.test(decodedName.name) || (uncompressedSize === 0 && (externalAttributes & 0x10) !== 0);

    /** @type {import("./zip-write.js").RawZipData} */
    const raw = {
      archive,
      dataOffset: 0,
      compressedSize,
      uncompressedSize,
      crc32: view.getUint32(position + 16, true),
      method: view.getUint16(position + 10, true),
      flags,
      versionNeeded: view.getUint16(position + 6, true),
      versionMadeBy: view.getUint16(position + 4, true),
      internalAttributes: view.getUint16(position + 36, true),
      externalAttributes,
      dosTime: view.getUint16(position + 12, true),
      dosDate: view.getUint16(position + 14, true),
      localExtra: new Uint8Array(0),
      centralExtra
    };

    /** @type {ZipItem["error"]} */
    let error = flags & 0b1000001 ? "encrypted" : null;
    try {
      const local = await readLocalHeader(archive, localOffset + shift);
      raw.dataOffset = local.dataOffset;
      raw.localExtra = local.extra;
      if (local.dataOffset + compressedSize > archive.size) {
        error = "corrupt";
      }
    } catch (cause) {
      if (!(cause instanceof ZipReadError)) {
        throw cause;
      }
      error = "corrupt";
    }

    items.push({
      path: decodedName.name.split(/[/\\]/).filter((segment) => segment !== "" && segment !== "." && segment !== ".."),
      isDirectory,
      size: uncompressedSize,
      lastModified: entryTime(raw),
      raw,
      decodedName,
      error
    });
    position = recordEnd;
  }

  return items;
}

/** @param {Blob} archive */
async function readEnd(archive) {
  if (archive.size < 22) {
    throw new ZipReadError("not-zip", "Too short to be a ZIP");
  }

  const tailStart = Math.max(0, archive.size - (22 + max16));
  const tail = await bytesAt(archive, tailStart, archive.size - tailStart);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  // The end record is the last one whose comment reaches the end of the file; failing that, the last one at all.
  let endPosition = -1;
  for (let position = tail.length - 22; position >= 0; position -= 1) {
    if (view.getUint32(position, true) !== 0x06054b50) {
      continue;
    }
    if (position + 22 + view.getUint16(position + 20, true) === tail.length) {
      endPosition = position;
      break;
    }
    if (endPosition < 0) {
      endPosition = position;
    }
  }
  if (endPosition < 0) {
    throw new ZipReadError("not-zip", "No end of central directory record");
  }

  let disk = view.getUint16(endPosition + 4, true);
  let centralDisk = view.getUint16(endPosition + 6, true);
  let entryCount = view.getUint16(endPosition + 10, true);
  let centralSize = view.getUint32(endPosition + 12, true);
  let centralOffset = view.getUint32(endPosition + 16, true);
  let centralEnd = tailStart + endPosition;

  const locatorPosition = endPosition - 20;
  if (locatorPosition >= 0 && view.getUint32(locatorPosition, true) === 0x07064b50) {
    const recordOffset = readUint64(view, locatorPosition + 8);
    const record = await bytesAt(archive, recordOffset, 56);
    const recordView = new DataView(record.buffer, record.byteOffset, record.byteLength);
    if (record.length < 56 || recordView.getUint32(0, true) !== 0x06064b50) {
      throw new ZipReadError("corrupt", "The ZIP64 end record is missing");
    }
    disk = recordView.getUint32(16, true);
    centralDisk = recordView.getUint32(20, true);
    entryCount = readUint64(recordView, 32);
    centralSize = readUint64(recordView, 40);
    centralOffset = readUint64(recordView, 48);
    centralEnd = recordOffset;
  }

  if (disk !== 0 || centralDisk !== 0) {
    throw new ZipReadError("multi-disk", "Split archives are not supported");
  }

  // Data prepended to the archive (a self-extractor, for one) moves every offset by the same amount.
  let shift = 0;
  if (centralOffset + centralSize !== centralEnd && centralEnd - centralSize >= 0) {
    const expected = centralEnd - centralSize;
    const signature = await bytesAt(archive, expected, 4);
    if (signature.length === 4 && new DataView(signature.buffer).getUint32(0, true) === 0x02014b50) {
      shift = expected - centralOffset;
      centralOffset = expected;
    }
  }
  if (centralOffset + centralSize > archive.size) {
    throw new ZipReadError("corrupt", "The central directory lies outside the file");
  }

  return { entryCount, centralOffset, centralSize, shift };
}

/** @param {Blob} archive @param {number} offset */
async function readLocalHeader(archive, offset) {
  // One read covers the header, the name and the usual extra fields.
  const head = await bytesAt(archive, offset, 30 + 1024);
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 30 || view.getUint32(0, true) !== 0x04034b50) {
    throw new ZipReadError("corrupt", "A local header is missing");
  }

  const nameLength = view.getUint16(26, true);
  const extraLength = view.getUint16(28, true);
  const extraStart = 30 + nameLength;
  const extra =
    extraStart + extraLength <= head.length
      ? head.slice(extraStart, extraStart + extraLength)
      : await bytesAt(archive, offset + extraStart, extraLength);
  if (extra.length !== extraLength) {
    throw new ZipReadError("corrupt", "A local header is cut off");
  }

  return { dataOffset: offset + extraStart + extraLength, extra };
}

/**
 * The modification time, for showing it: the UTC "UT" field when there is one, else the MS-DOS local time.
 * @param {import("./zip-write.js").RawZipData} raw
 */
function entryTime(raw) {
  const timestamp = findExtraField(raw.centralExtra, 0x5455) ?? findExtraField(raw.localExtra, 0x5455);
  if (timestamp && timestamp.length >= 5 && timestamp[0] & 1) {
    return new DataView(timestamp.buffer, timestamp.byteOffset, timestamp.byteLength).getUint32(1, true) * 1000;
  }

  const { dosDate, dosTime } = raw;
  const date = new Date(
    1980 + (dosDate >> 9),
    ((dosDate >> 5) & 0x0f) - 1,
    dosDate & 0x1f,
    dosTime >> 11,
    (dosTime >> 5) & 0x3f,
    (dosTime & 0x1f) * 2
  );
  return Number.isNaN(date.getTime()) ? undefined : date.getTime();
}

/** @param {Uint8Array} extra @param {number} wanted */
function findExtraField(extra, wanted) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  for (let position = 0; position + 4 <= extra.length; ) {
    const id = view.getUint16(position, true);
    const size = view.getUint16(position + 2, true);
    if (position + 4 + size > extra.length) {
      return null;
    }
    if (id === wanted) {
      return extra.subarray(position + 4, position + 4 + size);
    }
    position += 4 + size;
  }
  return null;
}

/** @param {Blob} blob @param {number} offset @param {number} length */
async function bytesAt(blob, offset, length) {
  return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
}

/** @param {DataView} view @param {number} position */
function readUint64(view, position) {
  const value = view.getUint32(position, true) + view.getUint32(position + 4, true) * 0x100000000;
  if (!Number.isSafeInteger(value)) {
    throw new ZipReadError("corrupt", "A 64-bit size is out of range");
  }
  return value;
}
