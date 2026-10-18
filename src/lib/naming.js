// Filename rules. The first five functions are electron/naming.ts of the macOS app (tag v1.1.0) as it was; the Swift
// app (Sources/HangeulFilenameFixerCore/Naming.swift) is a port of that file and gives the same names. Keep them
// byte for byte equal to the original: the Swift tests are run against them (test/naming.test.js).
//
// Names are compared with === (code units), never after normalizing: telling an NFC name from its NFD spelling is the
// whole point.

const forbiddenCharacters = /[<>:"/\\|?*\u0000-\u001f]/g;
const reservedDeviceNames = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].flatMap((suffix) => [`COM${suffix}`, `LPT${suffix}`])
]);

const choseongLetters = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"];
const jungseongLetters = [..."ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"];
const jongseongLetters = [..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"];

/** The name windowsSafeStem uses when nothing is left of a stem. */
export const emptyStemName = "파일";

/**
 * Splits at the last dot, like path.parse: ".bashrc" has no extension, "a.tar.gz" has ".gz".
 * @param {string} fileName
 * @returns {{ stem: string, extension: string }}
 */
export function splitFileName(fileName) {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0) {
    return { stem: fileName, extension: "" };
  }

  return { stem: fileName.slice(0, dotIndex), extension: fileName.slice(dotIndex) };
}

/** @param {string} rawStem */
export function windowsSafeStem(rawStem) {
  let stem = rawStem.normalize("NFC").replace(forbiddenCharacters, "_").trim().replace(/[. ]+$/, "");

  if (stem.length === 0) {
    stem = "파일";
  }

  // Windows treats "CON", "con.tar.gz" and "NUL .txt" alike: the part before the first dot decides.
  const deviceName = (stem.split(".")[0] ?? "").trimEnd().toUpperCase();
  if (reservedDeviceNames.has(deviceName)) {
    stem = `_${stem}`;
  }

  return stem;
}

/**
 * Builds the NFC, Windows-safe file name from a stem and the original extension.
 * @param {string} stem
 * @param {string} extension
 */
export function windowsSafeFileName(stem, extension) {
  const safeExtension = extension.normalize("NFC").replace(forbiddenCharacters, "_");

  // Windows also drops a dot or space at the very end ("file." or "a.txt ").
  return `${windowsSafeStem(stem)}${safeExtension}`.replace(/[. ]+$/, "");
}

/** @param {string} fileName */
export function isNfcName(fileName) {
  return fileName === fileName.normalize("NFC");
}

/**
 * Shows a decomposed (NFD) name the way Windows often renders it: one letter per jamo.
 * @param {string} fileName
 */
export function decomposedDisplayName(fileName) {
  return Array.from(fileName, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;

    if (codePoint >= 0x1100 && codePoint <= 0x1112) {
      return choseongLetters[codePoint - 0x1100] ?? character;
    }
    if (codePoint >= 0x1161 && codePoint <= 0x1175) {
      return jungseongLetters[codePoint - 0x1161] ?? character;
    }
    if (codePoint >= 0x11a8 && codePoint <= 0x11c2) {
      return jongseongLetters[codePoint - 0x11a8] ?? character;
    }

    return character;
  }).join("");
}

// ---------------------------------------------------------------------------------------------------------------
// Additions for the web version. They explain the rules above; they never decide a name differently.

/**
 * @typedef {(
 *   | { code: "jamo", count: number }
 *   | { code: "nfc" }
 *   | { code: "forbidden", count: number }
 *   | { code: "leading-space" }
 *   | { code: "trailing" }
 *   | { code: "empty" }
 *   | { code: "reserved" }
 * )} NameReason
 */

/**
 * The Windows-safe name for a whole file or folder name, with the reasons it differs from the original.
 * `name` is always `windowsSafeFileName(...splitFileName(fileName))`; the reasons are found by repeating the same
 * steps one at a time.
 * @param {string} fileName
 * @returns {{ name: string, reasons: NameReason[] }}
 */
export function fixFileName(fileName) {
  const { stem, extension } = splitFileName(fileName);
  const name = windowsSafeFileName(stem, extension);
  /** @type {NameReason[]} */
  const reasons = [];

  const jamo = countDecomposedSyllables(fileName);
  if (jamo > 0) {
    reasons.push({ code: "jamo", count: jamo });
  }
  if (composeModernHangul(fileName) !== fileName.normalize("NFC")) {
    reasons.push({ code: "nfc" });
  }

  const nfcStem = stem.normalize("NFC");
  const nfcExtension = extension.normalize("NFC");
  const forbidden = countMatches(nfcStem, forbiddenCharacters) + countMatches(nfcExtension, forbiddenCharacters);
  if (forbidden > 0) {
    reasons.push({ code: "forbidden", count: forbidden });
  }

  const replacedStem = nfcStem.replace(forbiddenCharacters, "_");
  const trimmedStem = replacedStem.trim();
  const strippedStem = trimmedStem.replace(/[. ]+$/, "");
  if (replacedStem.trimStart().length !== replacedStem.length) {
    reasons.push({ code: "leading-space" });
  }

  const safeStem = windowsSafeStem(stem);
  const joined = `${safeStem}${nfcExtension.replace(forbiddenCharacters, "_")}`;
  if (replacedStem.trimEnd().length !== replacedStem.length || strippedStem !== trimmedStem || joined !== name) {
    reasons.push({ code: "trailing" });
  }
  if (strippedStem.length === 0) {
    reasons.push({ code: "empty" });
  }
  if (safeStem !== (strippedStem.length === 0 ? emptyStemName : strippedStem)) {
    reasons.push({ code: "reserved" });
  }

  return { name, reasons };
}

const isChoseong = (codePoint) => codePoint >= 0x1100 && codePoint <= 0x1112;
const isJungseong = (codePoint) => codePoint >= 0x1161 && codePoint <= 0x1175;
const isJongseong = (codePoint) => codePoint >= 0x11a8 && codePoint <= 0x11c2;
const isOpenSyllable = (codePoint) => codePoint >= 0xac00 && codePoint <= 0xd7a3 && (codePoint - 0xac00) % 28 === 0;

/**
 * Walks the modern Hangul syllables NFC composes: initial + medial (+ final) jamo, or an open syllable + final.
 * @param {string} text
 * @param {(syllable: number, start: number, end: number) => void} visit  start/end are code unit offsets
 */
function forEachDecomposedSyllable(text, visit) {
  // Every code point involved is in the BMP, so code units and code points coincide here.
  for (let index = 0; index < text.length; index += 1) {
    const first = text.charCodeAt(index);
    const second = text.charCodeAt(index + 1);

    if (isChoseong(first) && isJungseong(second)) {
      const third = text.charCodeAt(index + 2);
      const hasFinal = isJongseong(third);
      const syllable = 0xac00 + ((first - 0x1100) * 21 + (second - 0x1161)) * 28 + (hasFinal ? third - 0x11a7 : 0);
      const end = index + (hasFinal ? 3 : 2);
      visit(syllable, index, end);
      index = end - 1;
    } else if (isOpenSyllable(first) && isJongseong(second)) {
      visit(first + (second - 0x11a7), index, index + 2);
      index += 1;
    }
  }
}

/**
 * How many syllables of the name are written as separate jamo (what Windows shows as "ㅎㅏㄴ").
 * @param {string} text
 */
export function countDecomposedSyllables(text) {
  let count = 0;
  forEachDecomposedSyllable(text, () => {
    count += 1;
  });
  return count;
}

/** Only the modern Hangul composition NFC does, to tell it apart from any other change NFC makes. */
function composeModernHangul(text) {
  let composed = "";
  let copiedUpTo = 0;
  forEachDecomposedSyllable(text, (syllable, start, end) => {
    composed += text.slice(copiedUpTo, start) + String.fromCharCode(syllable);
    copiedUpTo = end;
  });
  return composed + text.slice(copiedUpTo);
}

/**
 * Splits a name into the parts written as separate jamo and the rest, for highlighting.
 * `display` is how Windows tends to show the part ("ㅎㅏㄴ"); `text` is the part as written.
 * @param {string} text
 * @returns {Array<{ text: string, display: string, decomposed: boolean }>}
 */
export function jamoSegments(text) {
  /** @type {Array<{ text: string, display: string, decomposed: boolean }>} */
  const segments = [];
  let copiedUpTo = 0;

  const push = (part, decomposed) => {
    if (part.length === 0) {
      return;
    }
    const display = decomposed ? decomposedDisplayName(part) : part;
    const last = segments.at(-1);
    if (last && last.decomposed === decomposed) {
      last.text += part;
      last.display += display;
    } else {
      segments.push({ text: part, display, decomposed });
    }
  };

  forEachDecomposedSyllable(text, (_syllable, start, end) => {
    push(text.slice(copiedUpTo, start), false);
    push(text.slice(start, end), true);
    copiedUpTo = end;
  });
  push(text.slice(copiedUpTo), false);

  return segments;
}

/** @param {string} text @param {RegExp} pattern a global pattern */
function countMatches(text, pattern) {
  return text.match(pattern)?.length ?? 0;
}
