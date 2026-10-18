// Code page 949 (Unified Hangul Code), the encoding legacy Korean Windows reads ZIP names in when the UTF-8 flag is
// off. Browsers can decode it (TextDecoder "euc-kr") but not encode it, and Node's ICU decoder is a different table,
// so both directions use the table in cp949-table.js. Loaded only when the CP949 option is used.
//
// Bytes 0x00–0x7F are ASCII. Two-byte codes have a lead byte 0x81–0xFE and a trail byte 0x41–0xFE; their "pointer"
// is (lead − 0x81) × 190 + (trail − 0x41), as in the WHATWG euc-kr index.
import { cp949Runs } from "./cp949-table.js";

const lastDigits = "0123456789ABCDEFGHIJKLMNOPQRSTUV";
const moreDigits = "abcdefghijklmnopqrstuvwxyz!#$%&*";

/** @type {{ byPointer: Uint16Array, byCodePoint: Map<number, number> } | undefined} */
let tables;

function loadTables() {
  if (tables) {
    return tables;
  }

  const byPointer = new Uint16Array(126 * 190);
  /** @type {Map<number, number>} */
  const byCodePoint = new Map();
  let position = 0;

  const readNumber = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const character = cp949Runs[position];
      position += 1;
      const more = moreDigits.indexOf(character);
      if (more >= 0) {
        value += more * scale;
        scale *= 32;
        continue;
      }
      const last = lastDigits.indexOf(character);
      if (last < 0) {
        throw new Error(`cp949 table: unexpected character at ${position - 1}`);
      }
      return value + last * scale;
    }
  };

  let pointer = 0;
  let codePoint = 0;
  while (position < cp949Runs.length) {
    pointer += readNumber();
    const zigzag = readNumber();
    codePoint += zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
    const length = readNumber() + 1;
    for (let offset = 0; offset < length; offset += 1) {
      byPointer[pointer] = codePoint;
      byCodePoint.set(codePoint, pointer);
      pointer += 1;
      codePoint += 1;
    }
  }

  tables = { byPointer, byCodePoint };
  return tables;
}

/**
 * True when the code point has a CP949 code.
 * @param {number} codePoint
 */
export function isCp949Encodable(codePoint) {
  return codePoint < 0x80 || loadTables().byCodePoint.has(codePoint);
}

/**
 * The CP949 bytes of `text`, or null when a character has no CP949 code.
 * @param {string} text
 * @returns {Uint8Array | null}
 */
export function encodeCp949(text) {
  const { byCodePoint } = loadTables();
  const bytes = [];

  for (const character of text) {
    const codePoint = /** @type {number} */ (character.codePointAt(0));
    if (codePoint < 0x80) {
      bytes.push(codePoint);
      continue;
    }
    const pointer = byCodePoint.get(codePoint);
    if (pointer === undefined) {
      return null;
    }
    bytes.push(0x81 + Math.floor(pointer / 190), 0x41 + (pointer % 190));
  }

  return Uint8Array.from(bytes);
}

/**
 * Replaces each character without a CP949 code.
 * @param {string} text
 * @param {string} [replacement]
 * @returns {{ text: string, replaced: string[] }} `replaced` lists the characters that were replaced, in order
 */
export function replaceNonCp949(text, replacement = "_") {
  /** @type {string[]} */
  const replaced = [];
  let result = "";

  for (const character of text) {
    if (isCp949Encodable(/** @type {number} */ (character.codePointAt(0)))) {
      result += character;
    } else {
      result += replacement;
      replaced.push(character);
    }
  }

  return { text: result, replaced };
}

/**
 * Decodes CP949 bytes. Returns null at the first byte sequence that is not a CP949 code.
 * @param {Uint8Array} bytes
 * @returns {string | null}
 */
export function decodeCp949(bytes) {
  const { byPointer } = loadTables();
  let text = "";

  for (let index = 0; index < bytes.length; index += 1) {
    const lead = bytes[index];
    if (lead < 0x80) {
      text += String.fromCharCode(lead);
      continue;
    }

    const trail = bytes[index + 1];
    if (lead < 0x81 || lead > 0xfe || trail === undefined || trail < 0x41 || trail > 0xfe) {
      return null;
    }
    const codePoint = byPointer[(lead - 0x81) * 190 + (trail - 0x41)];
    if (codePoint === 0) {
      return null;
    }
    text += String.fromCharCode(codePoint);
    index += 1;
  }

  return text;
}
