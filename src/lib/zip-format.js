// What reading and writing a ZIP have in common.

/** The largest 16- and 32-bit values. In a header they say that the real value is in a ZIP64 record. */
export const max16 = 0xffff;
export const max32 = 0xffffffff;

/** General purpose bit 11: the name is UTF-8. */
export const utf8Flag = 1 << 11;

/**
 * "Version made by" hosts that are DOS or Windows: names may use a backslash as a separator, and a code page; external
 * attributes are DOS attributes. NTFS is 10 in PKWARE's list and 11 in Info-ZIP's and 7-Zip's (where 10 is TOPS-20), so
 * both count.
 */
export const windowsHosts = new Set([0, 6, 10, 11, 14]);

/** Read at a time where small pieces follow each other: the browser takes about as long for 64 KB as for 1 KB. */
export const stretchLength = 64 * 1024;

/**
 * The extra fields of an entry with a wanted id, in order: `data`, and `bytes`, which is the data with its id and size in
 * front. A field that runs past the end stops the list.
 * @param {Uint8Array} extra @param {(id: number) => boolean} isWanted
 */
export function* extraFields(extra, isWanted) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  for (let position = 0; position + 4 <= extra.length; ) {
    const end = position + 4 + view.getUint16(position + 2, true);
    if (end > extra.length) {
      return;
    }
    if (isWanted(view.getUint16(position, true))) {
      yield { data: extra.subarray(position + 4, end), bytes: extra.subarray(position, end) };
    }
    position = end;
  }
}

/**
 * Reads pieces of `blob` that mostly follow each other, none longer than a stretch: the last stretch read serves the
 * next pieces too. A piece is a view into its stretch, so what is kept of it has to be copied.
 * @param {Blob} blob
 * @returns {(offset: number, length: number) => Promise<Uint8Array>}
 */
export function stretchReader(blob) {
  let start = -Infinity;
  let end = -Infinity;
  let stretch = Promise.resolve(new Uint8Array(0));
  return async (offset, length) => {
    // In a damaged archive an offset can lie below zero, which Blob.slice counts from the end.
    if (offset < 0) {
      return bytesAt(blob, offset, length);
    }
    if (offset < start || offset + length > end) {
      // Pieces far apart, as the headers of large files are, get no more than they ask for.
      end = offset + (offset >= start && offset < start + 2 * stretchLength ? stretchLength : length);
      start = offset;
      stretch = bytesAt(blob, start, end - start);
    }
    const position = offset - start;
    return (await stretch).subarray(position, position + length);
  };
}

/** @param {Blob} blob @param {number} offset @param {number} length */
export function bytesAt(blob, offset, length) {
  return bytesOf(blob.slice(offset, offset + length));
}

/**
 * All bytes of `blob`. A file that has changed on disk since it was added cannot be read; should a browser give the
 * bytes that are left of it, that is an error too.
 * @param {Blob} blob
 */
export async function bytesOf(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length !== blob.size) {
    throw new Error("Fewer bytes than the file had when it was added");
  }
  return bytes;
}
