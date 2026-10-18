// Reading the names inside a dropped ZIP. A ZIP name is bytes; which encoding they are in is often not written down:
//
// - bit 11 set: UTF-8 (what this site writes).
// - an Info-ZIP Unicode Path field (0x7075) whose CRC matches the name: the UTF-8 name in that field.
// - no flag, but valid UTF-8: UTF-8 (macOS Archive Utility and ditto write UTF-8 without the flag, often NFD).
// - no flag, valid CP949: CP949 (Windows Explorer, Bandizip, ALZip on Korean Windows).
// - otherwise CP437, the ZIP default.
//
// Some CP949 names are valid UTF-8 as well ("캡처" reads as "ĸó"), so readZip decides those for the whole archive:
// by the names that can only be one of the two, then by the system that made the entry (see `ambiguous`).
//
// After that, a name that was already garbled once (UTF-8 read as CP949, or UTF-8 or CP949 read as CP437 or
// Latin-1, then stored again) is put back when that gives Hangul.
import { decodeCp949, encodeCp949 } from "./cp949.js";
import { crc32 } from "./crc32.js";

/** Code page 437, bytes 0x80–0xFF. */
const cp437High =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

const hangul = /[가-힣\u1100-\u11ffㄱ-ㆎ]/;
const hangulSyllable = /[가-힣]/;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * @typedef {"utf8-flag" | "unicode-path" | "ascii" | "utf8" | "cp949" | "cp437"} NameEncoding
 * @typedef {"cp949-utf8" | "cp437-utf8" | "latin1-utf8" | "cp437-cp949" | "latin1-cp949"} Repair
 * @typedef {{ name: string, encoding: NameEncoding, repaired: Repair | null }} DecodedName
 * @typedef {"utf8" | "cp949" | "guess"} Ambiguous  what an unflagged name that is valid in both encodings is read as
 */

/**
 * @param {Uint8Array} bytes  the name as stored in the central directory
 * @param {number} flags      general purpose bit flag
 * @param {Uint8Array} extra  central directory extra fields
 * @param {{ ambiguous?: Ambiguous }} [options]
 * @returns {DecodedName}
 */
export function decodeEntryName(bytes, flags, extra, { ambiguous = "guess" } = {}) {
  const { name, encoding } = decodeBytes(bytes, flags, extra, ambiguous);
  const [repaired] = repairSegments([name]);
  return { name: repaired.name, encoding, repaired: repaired.how };
}

/**
 * @typedef {{ encoding: NameEncoding, repaired: Repair | null }} SegmentInfo
 *   how one path segment was read: "ascii" when the segment is ASCII (its bytes are the same in every encoding)
 */

/**
 * Decodes an entry name into path segments and repairs them (see repairSegments).
 * @param {Uint8Array} bytes @param {number} flags @param {Uint8Array} extra
 * @param {{ ambiguous?: Ambiguous, backslashSeparates?: boolean }} [options]
 *   backslashSeparates: archives made on Windows may use "\" between folders; elsewhere it is part of a name
 * @returns {{ decodedName: DecodedName, path: string[], pathInfo: SegmentInfo[], endsWithSeparator: boolean }}
 */
export function decodeEntryPath(bytes, flags, extra, { ambiguous = "guess", backslashSeparates = false } = {}) {
  const { name, encoding } = decodeBytes(bytes, flags, extra, ambiguous);
  const separator = backslashSeparates ? /[/\\]/ : /\//;
  const endsWithSeparator = backslashSeparates ? /[/\\]$/.test(name) : name.endsWith("/");

  /** @type {string[]} */
  const path = [];
  /** @type {SegmentInfo[]} */
  const pathInfo = [];
  /** @type {Repair | null} */
  let firstRepair = null;
  const segments = name.split(separator).filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  repairSegments(segments).forEach((repaired, index) => {
    path.push(repaired.name);
    pathInfo.push({ encoding: isAscii(segments[index]) ? "ascii" : encoding, repaired: repaired.how });
    firstRepair ??= repaired.how;
  });

  return {
    decodedName: { name: path.join("/") + (endsWithSeparator ? "/" : ""), encoding, repaired: firstRepair },
    path,
    pathInfo,
    endsWithSeparator
  };
}

/**
 * Repairs the segments of one path. A path garbled as a whole is repaired as a whole first, because a short segment
 * often cannot show on its own that it is garbled ("캡처" read as CP437 has none of the bytes the check looks for).
 * Only when that fails is each segment tried alone (a garbled file in a correctly named folder). A name is tried as
 * it is and then in NFC: a Mac may have stored the garbled name decomposed, while UTF-8 read as CP949 contains CJK
 * compatibility ideographs that NFC would change.
 * @param {string[]} segments
 * @returns {Array<{ name: string, how: Repair | null }>}
 */
function repairSegments(segments) {
  const attempt = (text) => repairGarbledName(text) ?? (text.normalize("NFC") === text ? null : repairGarbledName(text.normalize("NFC")));

  const whole = attempt(segments.join("/"));
  // Every repair keeps ASCII bytes as they are, and "/" is never part of a multi-byte code, so the parts line up.
  const parts = whole?.name.split("/");
  if (whole && parts?.length === segments.length) {
    return parts.map((part, index) => {
      const segment = segments[index];
      // A segment that reads as Korean and would come out without Hangul was right as it was ("책" next to a
      // garbled file would turn into "å").
      const keep = part === segment || part === segment.normalize("NFC") || (hangulSyllable.test(segment) && !hangulSyllable.test(part));
      return keep ? { name: segment, how: null } : { name: part, how: whole.how };
    });
  }

  return segments.map((segment) => {
    const repaired = attempt(segment);
    return repaired ? { name: repaired.name, how: repaired.how } : { name: segment, how: null };
  });
}

/** @param {string} text */
function isAscii(text) {
  return [...text].every((character) => character.charCodeAt(0) < 0x80);
}

/**
 * Which encodings an unflagged, non-ASCII name is valid in, for deciding a whole archive (readZip).
 * @param {Uint8Array} bytes @param {number} flags @param {Uint8Array} extra
 * @returns {{ utf8: boolean, cp949: boolean } | null} null when the name says its encoding or is ASCII
 */
export function possibleEncodings(bytes, flags, extra) {
  const asUtf8 = tryUtf8(bytes);
  if ((flags & (1 << 11) && asUtf8 !== null) || readUnicodePath(bytes, extra) !== null || bytes.every((byte) => byte < 0x80)) {
    return null;
  }
  return { utf8: asUtf8 !== null, cp949: decodeCp949(bytes) !== null };
}

/**
 * @param {Uint8Array} bytes @param {number} flags @param {Uint8Array} extra @param {Ambiguous} ambiguous
 * @returns {{ name: string, encoding: NameEncoding }}
 */
function decodeBytes(bytes, flags, extra, ambiguous) {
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
  if (asUtf8 !== null && asCp949 !== null) {
    const choice = ambiguous === "guess" ? (looksLikeLatinWords(asUtf8) ? "utf8" : "cp949") : ambiguous;
    return choice === "utf8" ? { name: asUtf8, encoding: "utf8" } : { name: asCp949, encoding: "cp949" };
  }
  if (asUtf8 !== null) {
    return { name: asUtf8, encoding: "utf8" };
  }
  if (asCp949 !== null) {
    return { name: asCp949, encoding: "cp949" };
  }

  return { name: decodeCp437(bytes), encoding: "cp437" };
}

/**
 * True when every non-ASCII character sits next to an ASCII letter, as accented letters do in words ("café",
 * "naïve"). CP949 Hangul misread as UTF-8 gives runs of Latin letters with nothing around them ("ĸó.PNG").
 * @param {string} text
 */
function looksLikeLatinWords(text) {
  const characters = [...text];
  const isAsciiLetter = (character) => character !== undefined && /^[A-Za-z]$/.test(character);
  return characters.every(
    (character, index) => character.charCodeAt(0) < 0x80 || isAsciiLetter(characters[index - 1]) || isAsciiLetter(characters[index + 1])
  );
}

/**
 * Puts back a name that was decoded with the wrong code page and then stored again, when that gives Hangul.
 * @param {string} name
 * @returns {{ name: string, how: Repair } | null}
 */
export function repairGarbledName(name) {
  if ([...name].every((character) => character.charCodeAt(0) < 0x80)) {
    return null;
  }

  // UTF-8 read as CP949 ("怨쇱젣" for "과제"): what Korean Windows shows for a Mac ZIP. It leaves Hangul in the name,
  // so it is tried before the Hangul check below.
  const asCp949 = encodeCp949(name);
  const fromCp949 = asCp949 ? tryUtf8(asCp949) : null;
  if (fromCp949 !== null && fromCp949 !== name && hangulSyllable.test(fromCp949) && isClean(fromCp949)) {
    return { name: fromCp949, how: "cp949-utf8" };
  }

  if (hangul.test(name)) {
    return null;
  }

  const asCp437 = encodeCp437(name);
  const asLatin1 = [...name].every((character) => character.charCodeAt(0) <= 0xff)
    ? Uint8Array.from(name, (character) => character.charCodeAt(0))
    : null;

  /** @type {Array<[Uint8Array | null, (bytes: Uint8Array) => string | null, Repair]>} */
  const attempts = [
    [asCp437, tryUtf8, "cp437-utf8"],
    [asLatin1, tryUtf8, "latin1-utf8"],
    [asCp437, decodeGarbledCp949, "cp437-cp949"],
    [asLatin1, decodeGarbledCp949, "latin1-cp949"]
  ];
  for (const [bytes, decode, how] of attempts) {
    const repaired = bytes ? decode(bytes) : null;
    if (repaired !== null && hangulSyllable.test(repaired) && isClean(repaired)) {
      return { name: repaired, how };
    }
  }

  return null;
}

/**
 * CP949 for guessing whether Latin-1 or CP437 text is garbled Korean, with three limits:
 * - only the KS X 1001 part (both bytes 0xA1–0xFE): elsewhere the trail bytes are ASCII letters, so "Ångström" would
 *   read as rare Hangul;
 * - every two-byte code must be a Hangul syllable;
 * - at least one lead byte must be 0xB0–0xBF, which in Latin-1 is a symbol (°±²³´µ¶·¸¹º»¼½¾¿) and in CP437 a box
 *   drawing character. Real accented names ("INFORMAÇÃO", "ÄÖ") only have letters there.
 * @param {Uint8Array} bytes
 */
function decodeGarbledCp949(bytes) {
  let symbolLead = false;
  for (let index = 0; index < bytes.length; index += 1) {
    const lead = bytes[index];
    if (lead < 0x80) {
      continue;
    }
    const trail = bytes[index + 1];
    if (lead < 0xb0 || lead > 0xc8 || !(trail >= 0xa1 && trail <= 0xfe)) {
      return null;
    }
    symbolLead ||= lead <= 0xbf;
    index += 1;
  }
  return symbolLead ? decodeCp949(bytes) : null;
}

/** No control characters or replacement characters. @param {string} text */
function isClean(text) {
  return !/[\u0000-\u001f\ufffd]/.test(text);
}

/** @param {Uint8Array} bytes */
function tryUtf8(bytes) {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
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
