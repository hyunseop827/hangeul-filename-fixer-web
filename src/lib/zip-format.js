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
