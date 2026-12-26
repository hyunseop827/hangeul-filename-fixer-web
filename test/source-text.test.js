// The sources must say what they seem to say. A test that compares an NFC name with an NFD one proves nothing if an
// editor saved both spellings the same way, so (as in the macOS app's SwiftPitfallTests) every text file of the
// project is checked: it is NFC, and every character that is invisible, combining, a conjoining jamo, a Hangul
// filler or changed by NFC is written as an escape, never as itself.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const skippedFolders = new Set([".git", ".claude", ".wrangler", "node_modules", "dist", "results", "test-results", "playwright-report"]);
const textFile = /\.(m?js|cjs|html|css|md|jsonc?|txt|svg|xml|toml|ya?ml)$|^(_headers|_redirects|\.gitignore|\.gitattributes|\.npmrc|\.nvmrc|LICENSE)$/;

/** @param {string} folder @returns {string[]} */
function textFiles(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return skippedFolders.has(entry.name) ? [] : textFiles(path);
    }
    return textFile.test(entry.name) && entry.name !== "package-lock.json" && !entry.name.endsWith(".report.html") ? [path] : [];
  });
}

/** @param {string} character */
function mustBeEscaped(character) {
  const codePoint = /** @type {number} */ (character.codePointAt(0));
  if (character === "\n") {
    return false;
  }
  if (/[\p{M}\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u.test(character) || (/\p{Zs}/u.test(character) && character !== " ")) {
    return true;
  }
  const isConjoiningJamo =
    (codePoint >= 0x1100 && codePoint <= 0x11ff) || (codePoint >= 0xa960 && codePoint <= 0xa97f) || (codePoint >= 0xd7b0 && codePoint <= 0xd7ff);
  // Hangul fillers and the blank Braille pattern are letters that draw nothing.
  const isBlankLetter = codePoint === 0x3164 || codePoint === 0xffa0 || codePoint === 0x2800;
  return isConjoiningJamo || isBlankLetter || codePoint === 0xfffd || character.normalize("NFC") !== character;
}

test("every text file is NFC and writes invisible or unstable characters as escapes", () => {
  const files = textFiles(root);
  // A walk that found nothing would pass; the project has well over this many text files.
  assert.ok(files.length >= 20, `only ${files.length} files found`);
  assert.ok(files.some((file) => file.endsWith(join("src", "lib", "naming.js"))));
  assert.ok(files.some((file) => file.endsWith(".gitignore")));

  const problems = [];
  for (const file of files) {
    const path = relative(root, file);
    const text = readFileSync(file, "utf8");
    if (text !== text.normalize("NFC")) {
      problems.push(`${path} is not NFC`);
    }
    text.split("\n").forEach((line, index) => {
      for (const character of line) {
        if (mustBeEscaped(character)) {
          problems.push(`${path}:${index + 1}: U+${character.codePointAt(0)?.toString(16).toUpperCase()} written as itself`);
        }
      }
    });
  }
  assert.deepEqual(problems, []);
});

test("no module of the site has a lookbehind: Safari before 16.4 would not load the file at all", () => {
  const files = textFiles(join(root, "src")).filter((file) => /\(\?<[=!]/.test(readFileSync(file, "utf8")));
  assert.deepEqual(files.map((file) => relative(root, file)), []);
});

test("the check itself sees decomposed syllables, combining marks, odd spaces and blank letters", () => {
  const syllable = String.fromCharCode(0x1112, 0x1161, 0x11ab);
  assert.ok([...syllable].every(mustBeEscaped));
  for (const codePoint of [0x0301, 0x00a0, 0x3000, 0x200b, 0xfeff, 0x2028, 0x0009, 0x000d, 0x212a, 0x3164, 0xffa0, 0x2800, 0xf900]) {
    assert.ok(mustBeEscaped(String.fromCharCode(codePoint)), codePoint.toString(16));
  }
  for (const visible of ["한", "ㄱ", " ", "é", "😀", "─"]) {
    assert.ok(!mustBeEscaped(visible), visible);
  }
});
