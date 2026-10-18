// Reading the names inside a dropped ZIP. A ZIP name is bytes; which encoding they are in is often not written down:
//
// - bit 11 set: UTF-8 (what this site writes).
// - an Info-ZIP Unicode Path field (0x7075) whose CRC matches the name: the UTF-8 name in that field.
// - no flag, but valid UTF-8: UTF-8 (macOS Archive Utility and ditto write NFD UTF-8 without the flag).
// - no flag, valid CP949: CP949 (Windows Explorer, Bandizip, ALZip on Korean Windows).
// - otherwise CP437, the ZIP default.
//
// After that, a name that was already garbled once (UTF-8 or CP949 bytes read as CP437 or Latin-1, then written
// again as UTF-8) is put back when doing so gives Hangul.
import { decodeCp949 } from "./cp949.js";
import { crc32 } from "./crc32.js";

/** Code page 437, bytes 0x80–0xFF. */
const cp437High =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

const hangul = /[가-힣ᄀ-ᇿㄱ-ㆎ]/;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * @typedef {"utf8-flag" | "unicode-path" | "ascii" | "utf8" | "cp949" | "cp437"} NameEncoding
 * @typedef {{ name: string, encoding: NameEncoding, repaired: null | "cp437-utf8" | "latin1-utf8" | "cp437-cp949" | "latin1-cp949" }} DecodedName
 */

/**
 * @param {Uint8Array} bytes  the name as stored in the central directory
 * @param {number} flags      general purpose bit flag
 * @param {Uint8Array} extra  central directory extra fields
 * @returns {DecodedName}
 */
export function decodeEntryName(bytes, flags, extra) {
  const { name, encoding } = decodeBytes(bytes, flags, extra);
  const repaired = repairGarbledName(name);
  return repaired ? { name: repaired.name, encoding, repaired: repaired.how } : { name, encoding, repaired: null };
}

/**
 * @param {Uint8Array} bytes @param {number} flags @param {Uint8Array} extra
 * @returns {{ name: string, encoding: NameEncoding }}
 */
function decodeBytes(bytes, flags, extra) {
  const asUtf8 = tryUtf8(bytes);

  if (flags & (1 << 11) && asUtf8 !== null) {
    return { name: asUtf8, encoding: "utf8-flag" };
  }

  const unicodePath = readUnicodePath(bytes, extra);
  if (unicodePath !== null) {
    return { name: unicodePath, encoding: "unicode-path" };
  }

  if (bytes.every((byte) => byte < 0x80)) {
    return { name: String.fromCharCode(...bytes), encoding: "ascii" };
  }

  const asCp949 = decodeCp949(bytes);
  // A short CP949 name can happen to be valid UTF-8 too; it then reads as Latin-1 symbols (U+0080–U+00BF), which
  // real names hardly ever consist of.
  if (asUtf8 !== null && !(asCp949 !== null && hangul.test(asCp949) && onlyLatin1Symbols(asUtf8))) {
    return { name: asUtf8, encoding: "utf8" };
  }
  if (asCp949 !== null) {
    return { name: asCp949, encoding: "cp949" };
  }

  return { name: decodeCp437(bytes), encoding: "cp437" };
}

/**
 * Puts back a name that was decoded with the wrong code page and then stored again, when that gives Hangul.
 * @param {string} name
 * @returns {{ name: string, how: "cp437-utf8" | "latin1-utf8" | "cp437-cp949" | "latin1-cp949" } | null}
 */
export function repairGarbledName(name) {
  if (hangul.test(name) || [...name].every((character) => character.charCodeAt(0) < 0x80)) {
    return null;
  }

  const asCp437 = encodeCp437(name);
  const asLatin1 = [...name].every((character) => character.charCodeAt(0) <= 0xff)
    ? Uint8Array.from(name, (character) => character.charCodeAt(0))
    : null;

  /** @type {Array<[Uint8Array | null, (bytes: Uint8Array) => string | null, "cp437-utf8" | "latin1-utf8" | "cp437-cp949" | "latin1-cp949"]>} */
  const attempts = [
    [asCp437, tryUtf8, "cp437-utf8"],
    [asLatin1, tryUtf8, "latin1-utf8"],
    [asCp437, decodeKsX1001, "cp437-cp949"],
    [asLatin1, decodeKsX1001, "latin1-cp949"]
  ];
  for (const [bytes, decode, how] of attempts) {
    const repaired = bytes ? decode(bytes) : null;
    if (repaired !== null && hangul.test(repaired) && !/[\u0000-\u001f�]/.test(repaired)) {
      return { name: repaired, how };
    }
  }

  return null;
}

/**
 * CP949 limited to its KS X 1001 part (both bytes 0xA1–0xFE), for guessing. The rest of CP949 has trail bytes that are
 * ASCII letters, so an accented Latin name ("Ångström") would read as rare Hangul.
 * @param {Uint8Array} bytes
 */
function decodeKsX1001(bytes) {
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] >= 0x80) {
      if (bytes[index] < 0xa1 || !(bytes[index + 1] >= 0xa1)) {
        return null;
      }
      index += 1;
    }
  }
  return decodeCp949(bytes);
}

/** @param {Uint8Array} bytes */
function tryUtf8(bytes) {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/** @param {string} text */
function onlyLatin1Symbols(text) {
  return [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code < 0x80 || (code >= 0x80 && code <= 0xbf);
  });
}

/**
 * The Info-ZIP Unicode Path extra field: version 1, the CRC-32 of the stored name, then the UTF-8 name.
 * @param {Uint8Array} nameBytes @param {Uint8Array} extra
 */
function readUnicodePath(nameBytes, extra) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  for (let position = 0; position + 4 <= extra.length; ) {
    const id = view.getUint16(position, true);
    const size = view.getUint16(position + 2, true);
    if (position + 4 + size > extra.length) {
      return null;
    }
    if (id === 0x7075 && size >= 5 && view.getUint8(position + 4) === 1 && view.getUint32(position + 5, true) === crc32(nameBytes)) {
      return tryUtf8(extra.subarray(position + 9, position + 4 + size));
    }
    position += 4 + size;
  }
  return null;
}

/** @param {Uint8Array} bytes */
export function decodeCp437(bytes) {
  return Array.from(bytes, (byte) => (byte < 0x80 ? String.fromCharCode(byte) : cp437High[byte - 0x80])).join("");
}

/** @param {string} text @returns {Uint8Array | null} */
export function encodeCp437(text) {
  const bytes = [];
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    const index = cp437High.indexOf(character);
    if (index < 0) {
      return null;
    }
    bytes.push(0x80 + index);
  }
  return Uint8Array.from(bytes);
}

