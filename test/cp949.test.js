import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decodeCp949, encodeCp949, isCp949Encodable, replaceNonCp949 } from "../src/lib/cp949.js";
import { decodeCp437, encodeCp437 } from "../src/lib/zip-names.js";
import { hasPython, python } from "./tools.js";

describe("CP949 table", () => {
  test("every two-byte code decodes as Python's cp949 codec decodes it, and nothing else decodes", { skip: !hasPython && "python3 missing" }, () => {
    const expected = python(`
import json
m = {}
for lead in range(0x81, 0xFF):
    for trail in range(0x41, 0xFF):
        try:
            m[f"{lead:02x}{trail:02x}"] = ord(bytes([lead, trail]).decode("cp949"))
        except UnicodeDecodeError:
            pass
print(json.dumps(m))
`);
    assert.equal(Object.keys(expected).length, 17048);

    const wrong = [];
    for (let lead = 0x80; lead <= 0xff; lead += 1) {
      for (let trail = 0x00; trail <= 0xff; trail += 1) {
        const key = `${lead.toString(16).padStart(2, "0")}${trail.toString(16).padStart(2, "0")}`;
        const decoded = decodeCp949(Uint8Array.of(lead, trail));
        const want = expected[key] === undefined ? null : String.fromCharCode(expected[key]);
        if (decoded !== want) {
          wrong.push(`${key}: ${decoded === null ? "null" : decoded.codePointAt(0)?.toString(16)} vs ${want?.codePointAt(0)?.toString(16)}`);
        }
      }
    }
    assert.deepEqual(wrong.slice(0, 10), []);
  });

  test("encoding is the inverse of decoding for all 17,048 codes", () => {
    let count = 0;
    for (let lead = 0x81; lead <= 0xfe; lead += 1) {
      for (let trail = 0x41; trail <= 0xfe; trail += 1) {
        const decoded = decodeCp949(Uint8Array.of(lead, trail));
        if (decoded === null) {
          continue;
        }
        count += 1;
        assert.deepEqual(encodeCp949(decoded), Uint8Array.of(lead, trail), decoded);
      }
    }
    assert.equal(count, 17048);
  });

  test("all 11,172 modern Hangul syllables have a code", () => {
    for (let value = 0xac00; value <= 0xd7a3; value += 1) {
      assert.ok(isCp949Encodable(value), value.toString(16));
    }
  });

  test("names in and out", () => {
    assert.deepEqual(encodeCp949("한글.txt"), Uint8Array.of(0xc7, 0xd1, 0xb1, 0xdb, 0x2e, 0x74, 0x78, 0x74));
    assert.equal(decodeCp949(Uint8Array.of(0xc7, 0xd1, 0xb1, 0xdb, 0x2e, 0x74, 0x78, 0x74)), "한글.txt");
    assert.equal(decodeCp949(Uint8Array.of(0x81, 0x41)), "갂", "a UHC extension syllable");
    assert.equal(encodeCp949("\u{1F600}.txt"), null, "emoji");
    assert.equal(encodeCp949("\u1112\u1161\u11ab"), null, "conjoining jamo (NFD) have no code");
    assert.equal(encodeCp949("é"), null);
    assert.deepEqual(encodeCp949(""), new Uint8Array(0));
  });

  test("invalid byte sequences", () => {
    assert.equal(decodeCp949(Uint8Array.of(0x80)), null);
    assert.equal(decodeCp949(Uint8Array.of(0xff, 0xa1)), null);
    assert.equal(decodeCp949(Uint8Array.of(0xb0)), null, "a lead byte at the end");
    assert.equal(decodeCp949(Uint8Array.of(0xb0, 0x20)), null, "a trail byte below 0x41");
    assert.equal(decodeCp949(Uint8Array.of(0xc9, 0xa1)), null, "a user-defined area");
  });

  test("replaceNonCp949 keeps what CP949 can say", () => {
    assert.deepEqual(replaceNonCp949("사진\u{1F600}.jpg"), { text: "사진_.jpg", replaced: ["\u{1F600}"] });
    assert.deepEqual(replaceNonCp949("café.txt"), { text: "caf_.txt", replaced: ["é"] });
    assert.deepEqual(replaceNonCp949("한글 漢字 ㄱ ① ½.txt"), { text: "한글 漢字 ㄱ ① ½.txt", replaced: [] });
  });
});

describe("CP437 table", () => {
  test("bytes 0x80–0xFF decode as Python's cp437 codec decodes them", { skip: !hasPython && "python3 missing" }, () => {
    const expected = python(`import json; print(json.dumps(bytes(range(0x80, 0x100)).decode("cp437")))`);
    const bytes = Uint8Array.from({ length: 128 }, (_, index) => 0x80 + index);
    assert.equal(decodeCp437(bytes), expected);
    assert.deepEqual(encodeCp437(expected), bytes);
  });
});
