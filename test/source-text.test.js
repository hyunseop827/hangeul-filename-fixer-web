// The sources must say what they seem to say. A test that compares an NFC name with an NFD one proves nothing if an
// editor saved both spellings the same way, so (as in the macOS app's SwiftPitfallTests) the sources are checked:
// they are NFC, and every character that is invisible, combining, a conjoining jamo or changed by NFC is written as
// an escape, never as itself.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const folders = ["src/lib", "test", "scripts"];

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
  return isConjoiningJamo || codePoint === 0xfffd || character.normalize("NFC") !== character;
}

test("the sources are NFC and write invisible or unstable characters as escapes", () => {
  const problems = [];
  for (const folder of folders) {
    for (const name of readdirSync(join(root, folder))) {
      if (!/\.(m?js)$/.test(name)) {
        continue;
      }
      const path = `${folder}/${name}`;
      const text = readFileSync(join(root, path), "utf8");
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
  }
  assert.deepEqual(problems, []);
});

test("the check itself sees a decomposed syllable, a combining mark and a no-break space", () => {
  const syllable = String.fromCharCode(0x1112, 0x1161, 0x11ab);
  assert.ok([...syllable].every(mustBeEscaped));
  assert.ok(mustBeEscaped(String.fromCharCode(0x0301)));
  assert.ok(mustBeEscaped(String.fromCharCode(0x00a0)));
  assert.ok(mustBeEscaped(String.fromCharCode(0x212a)), "KELVIN SIGN changes in NFC");
  assert.ok(!mustBeEscaped("한"));
  assert.ok(!mustBeEscaped("ㄱ"));
  assert.ok(!mustBeEscaped(" "));
});
