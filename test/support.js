// Helpers shared by the tests. The ones for names are ported from
// Tests/HangeulFilenameFixerCoreTests/TestSupport.swift of the macOS app.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Decomposes every modern Hangul syllable into conjoining jamo, the way macOS stores a Korean name (NFD). Everything
 * else is left as it is, as in the Swift helper.
 * @param {string} text
 */
export function decomposed(text) {
  let result = "";
  for (const character of text) {
    const value = /** @type {number} */ (character.codePointAt(0));
    if (value < 0xac00 || value > 0xd7a3) {
      result += character;
      continue;
    }
    const index = value - 0xac00;
    const initial = Math.floor(index / 588);
    const medial = Math.floor((index % 588) / 28);
    const final = index % 28;
    result += String.fromCharCode(0x1100 + initial, 0x1161 + medial) + (final === 0 ? "" : String.fromCharCode(0x11a7 + final));
  }
  return result;
}

/** "U+1112 U+1161" for messages. @param {string} text */
export function hex(text) {
  return [...text].map((character) => `U+${character.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}`).join(" ") || "(empty)";
}

/** "1100 1161" → "가"-ish text; "-" is the empty string. @param {string} codes */
export function fromHex(codes) {
  return codes === "-" ? "" : String.fromCodePoint(...codes.split(" ").map((code) => Number.parseInt(code, 16)));
}

/**
 * strictEqual with both sides shown as code points: an NFC and an NFD name print alike.
 * @param {string} actual @param {string} expected @param {string} [label]
 */
export function sameSpelling(actual, expected, label = "") {
  assert.strictEqual(actual, expected, `${label}\n  actual:   ${hex(actual)}\n  expected: ${hex(expected)}`);
}

/**
 * A temporary folder that is removed after `use` returns.
 * @template T @param {(folder: string) => T | Promise<T>} use
 */
export async function withTemporaryFolder(use) {
  const folder = mkdtempSync(join(tmpdir(), "hff-test-"));
  try {
    return await use(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
