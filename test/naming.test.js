// The filename-rule tests of the macOS app, ported case for case (same inputs, same expected names), then the tests
// of what the web version adds. Each describe() names the Swift suite and file it comes from.
//
// Not ported, because the web version has no such code: the copy engine and the file system (FileCopyTests,
// VolumeTests, UmaskTests, most of EdgeCaseTests and SwiftPitfallTests), the typed-name field (customStem), Node's
// path helpers, and the tests of Swift or Foundation behavior the Swift port had to avoid.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  countDecomposedSyllables,
  decomposedDisplayName,
  fixFileName,
  isNfcName,
  jamoSegments,
  splitFileName,
  windowsSafeFileName,
  windowsSafeStem
} from "../src/lib/naming.js";
import { numberedName } from "../src/lib/plan.js";
import { decomposed, fromHex, hex, sameSpelling } from "./support.js";

/** The name the macOS app gives a file stored as `fileName` (makePlan without a typed name). */
const plannedName = (fileName) => {
  const { stem, extension } = splitFileName(fileName);
  return windowsSafeFileName(stem, extension);
};

describe("NamingTests.swift (naming.test.ts)", () => {
  test("NFD names become NFC, including the extension", () => {
    const name = windowsSafeFileName(decomposed("홍길동_레포트_진짜최종"), ".hwp");

    sameSpelling(name, "홍길동_레포트_진짜최종.hwp");
    assert.ok(isNfcName(name));
    sameSpelling(windowsSafeFileName("자료", decomposed(".한글")), "자료.한글");
  });

  test("forbidden and control characters become underscores, in the stem and the extension", () => {
    sameSpelling(windowsSafeFileName('a<b>c:d"e/f\\g|h?i*j', ".txt"), "a_b_c_d_e_f_g_h_i_j.txt");
    sameSpelling(windowsSafeFileName("Q&A 2024", ".1분기?"), "Q&A 2024.1분기_");
    sameSpelling(windowsSafeFileName("bell\u0007", ".TX\u0001T"), "bell_.TX_T");
  });

  test("trailing dots and spaces are removed from the stem and the whole name", () => {
    sameSpelling(windowsSafeFileName("보고서. ", ".hwp"), "보고서.hwp");
    sameSpelling(windowsSafeFileName("file", "."), "file");
    sameSpelling(windowsSafeFileName("a", ".txt "), "a.txt");
    sameSpelling(windowsSafeFileName("  앞뒤 공백  ", ".pdf"), "앞뒤 공백.pdf");
  });

  test("an empty stem falls back to 파일", () => {
    sameSpelling(windowsSafeFileName("...", ".txt"), "파일.txt");
    sameSpelling(windowsSafeFileName("   ", ""), "파일");
  });

  test("reserved Windows device names get a leading underscore", () => {
    sameSpelling(windowsSafeFileName("CON", ".txt"), "_CON.txt");
    sameSpelling(windowsSafeFileName("nul ", ".txt"), "_nul.txt");
    sameSpelling(windowsSafeFileName("con.tar", ".gz"), "_con.tar.gz");
    sameSpelling(windowsSafeFileName("nul .tar", ".gz"), "_nul .tar.gz");
    sameSpelling(windowsSafeFileName("COM¹", ".txt"), "_COM¹.txt");
    sameSpelling(windowsSafeFileName("LPT9", ""), "_LPT9");
    sameSpelling(windowsSafeFileName("CONSOLE", ".txt"), "CONSOLE.txt");
    sameSpelling(windowsSafeFileName("COM10", ".txt"), "COM10.txt");
  });

  test("splitFileName splits at the last dot and keeps dotfiles whole", () => {
    assert.deepEqual(splitFileName("a.tar.gz"), { stem: "a.tar", extension: ".gz" });
    assert.deepEqual(splitFileName(".bashrc"), { stem: ".bashrc", extension: "" });
    assert.deepEqual(splitFileName("README"), { stem: "README", extension: "" });
    assert.deepEqual(splitFileName("file."), { stem: "file", extension: "." });
  });

  test("decomposedDisplayName shows each conjoining jamo as a separate letter", () => {
    sameSpelling(
      decomposedDisplayName(decomposed("홍길동_레포트_진짜최종_찐최종.hwp")),
      "ㅎㅗㅇㄱㅣㄹㄷㅗㅇ_ㄹㅔㅍㅗㅌㅡ_ㅈㅣㄴㅉㅏㅊㅚㅈㅗㅇ_ㅉㅣㄴㅊㅚㅈㅗㅇ.hwp"
    );
    sameSpelling(decomposedDisplayName("이미 NFC.pdf"), "이미 NFC.pdf");
  });

  test("decomposedDisplayName covers every modern Hangul syllable", () => {
    const leftovers = [];
    let count = 0;
    for (let value = 0xac00; value <= 0xd7a3; value += 1) {
      count += 1;
      const shown = decomposedDisplayName(decomposed(String.fromCharCode(value)));
      if (/[\u1100-\u11ff]/.test(shown)) {
        leftovers.push(`U+${value.toString(16)} left a conjoining jamo`);
      }
    }
    assert.equal(count, 11172);
    assert.deepEqual(leftovers, []);
  });

  test("every conjoining jamo is shown as the compatibility letter naming.ts lists for it", () => {
    const scalars = (from, to) => String.fromCodePoint(...Array.from({ length: to - from + 1 }, (_, index) => from + index));

    sameSpelling(decomposedDisplayName(scalars(0x1100, 0x1112)), "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ");
    sameSpelling(decomposedDisplayName(scalars(0x1161, 0x1175)), "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ");
    sameSpelling(decomposedDisplayName(scalars(0x11a8, 0x11c2)), "ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ");
    assert.deepEqual([...decomposedDisplayName("\u11b0\u11b1")].map((c) => c.codePointAt(0)), [0x313a, 0x313b]);

    const neighbors = "\u10ff\u1113\u115f\u1160\u1176\u11a7\u11c3";
    sameSpelling(decomposedDisplayName(neighbors), neighbors);
  });

  test("all 28 reserved device names get the underscore, and their neighbors do not", () => {
    const names = ["CON", "PRN", "AUX", "NUL"];
    for (const suffix of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "\u00b9", "\u00b2", "\u00b3"]) {
      names.push(`COM${suffix}`, `LPT${suffix}`);
    }
    assert.equal(names.length, 28);

    for (const name of names) {
      sameSpelling(windowsSafeStem(name), `_${name}`);
      sameSpelling(windowsSafeStem(name.toLowerCase()), `_${name.toLowerCase()}`);
      sameSpelling(windowsSafeFileName(`${name}.backup`, ".txt"), `_${name}.backup.txt`);
    }
    for (const name of ["COM0", "LPT0", "COM", "LPT", "COM10", "LPT10", "CONIN$", "CONOUT$", "COM\u2074", "NULL", "AUX1", "PRN1"]) {
      sameSpelling(windowsSafeStem(name), name);
    }
  });
});

describe("JavaScriptParityTests.swift", () => {
  test("white space is exactly JavaScript's set of 25 code points", () => {
    const javaScript = new Set([
      0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
      ...Array.from({ length: 11 }, (_, index) => 0x2000 + index)
    ]);
    assert.equal(javaScript.size, 25);

    const wrong = [];
    for (let value = 0; value <= 0x10ffff; value += 1) {
      if (value >= 0xd800 && value <= 0xdfff) {
        continue;
      }
      const character = String.fromCodePoint(value);
      if ((`x${character}`.trim() === "x") !== javaScript.has(value)) {
        wrong.push(value.toString(16));
      }
    }
    assert.deepEqual(wrong, []);
  });

  test("trim and trimEnd work on code points", () => {
    sameSpelling("  앞뒤 공백  ".trim(), "앞뒤 공백");
    sameSpelling("\u00a0\u3000\ufeffx\u2028\u2029\t\n".trim(), "x");
    sameSpelling("\u0085x\u0085".trim(), "\u0085x\u0085", "U+0085 is not white space in JavaScript");
    sameSpelling("\u200bx\u200b".trim(), "\u200bx\u200b");
    sameSpelling("\u180ex".trim(), "\u180ex");
    sameSpelling("\u001cx\u001c".trim(), "\u001cx\u001c");
    sameSpelling(" \u0301x ".trim(), "\u0301x", "the space goes, its combining mark stays");
    sameSpelling("   ".trim(), "");
    sameSpelling("".trim(), "");
    sameSpelling("  x  ".trimEnd(), "  x");
    sameSpelling("\ufeff".trimEnd(), "");
  });

  test('splitFileName follows lastIndexOf(".")', () => {
    const cases = [
      ["a.\u0301txt", "a", ".\u0301txt"],
      ["...", "..", "."],
      [".", ".", ""],
      ["..a", ".", ".a"],
      [".a.b", ".a", ".b"],
      ["a.", "a", "."],
      ["", "", ""],
      [decomposed("한글.txt"), decomposed("한글"), ".txt"]
    ];
    for (const [name, stem, extension] of cases) {
      const parts = splitFileName(name);
      sameSpelling(parts.stem, stem, hex(name));
      sameSpelling(parts.extension, extension, hex(name));
    }
  });

  test("windowsSafeFileName gives the names the TypeScript gave", () => {
    // (stem, extension, result of electron/naming.ts)
    const cases = [
      ["a<\u0338b", ".txt", "a\u226eb.txt"], // NFC first: "<" + solidus overlay is "≮", not forbidden
      ["CON.\u0301x", ".txt", "_CON.\u0301x.txt"],
      ["CON\u0301", ".txt", "CO\u0143.txt"],
      ["NUL \u0301", ".txt", "NUL \u0301.txt"],
      ["con\r\n", ".txt", "con__.txt"], // CR and LF are replaced before anything is trimmed
      ["\ufeffCON\ufeff", ".txt", "_CON.txt"],
      ["CON\u00a0", ".txt", "_CON.txt"],
      ["CON\u0085", ".txt", "CON\u0085.txt"],
      ["com\u00b2", "", "_com\u00b2"],
      ["\uff23\uff2f\uff2e", ".txt", "\uff23\uff2f\uff2e.txt"],
      ["a:\u0301b", ".txt", "a_\u0301b.txt"],
      ["x\r\ny", ".txt", "x__y.txt"],
      ["..", ".", "파일"],
      ["e", "\u0301", "e\u0301"], // joined as code points, not normalized again
      ["\u00a0이름\u00a0", ".txt", "이름.txt"],
      ["\u3000이름\u3000", ".txt", "이름.txt"],
      ["\ufeff이름\ufeff", ".txt", "이름.txt"],
      ["이름\u0085", ".txt", "이름\u0085.txt"],
      ["이름\u200b", ".txt", "이름\u200b.txt"],
      ["a.\u00a0.", ".txt", "a.\u00a0.txt"], // only "." and " " are stripped after the trim
      ["보고서: 최종?", ".txt", "보고서_ 최종_.txt"],
      ["Q&A 2024", ".1분기?", "Q&A 2024.1분기_"],
      ["\uac00\u11a8", ".txt", "\uac01.txt"], // LV + T composes
      ["\u1100\u1161\u11a8", ".txt", "\uac01.txt"],
      ["Aux", ".h", "_Aux.h"],
      ["prn.a.b", ".c", "_prn.a.b.c"],
      ["LPT\u00b3 ", ".x", "_LPT\u00b3.x"],
      ["COM0", "", "COM0"],
      ["\u212a", ".txt", "K.txt"],
      ["COM1\u0301", "", "COM1\u0301"],
      ["", "", "파일"],
      ["", ".txt", "파일.txt"]
    ];
    for (const [stem, extension, expected] of cases) {
      sameSpelling(windowsSafeFileName(stem, extension), expected, `${hex(stem)} + ${hex(extension)}`);
    }
    assert.deepEqual([..."파일"].map((c) => c.codePointAt(0)), [0xd30c, 0xc77c], "the fallback name is written in NFC");
  });

  test('the forbidden characters are exactly < > : " / \\ | ? * and U+0000–U+001F', () => {
    sameSpelling(windowsSafeFileName("a\u0000b\u001fc\u007fd\u0020e", ".t\u0000\u001f\u007f"), "a_b_c\u007fd e.t__\u007f");

    const punctuation = '<>:"/\\|?*';
    for (let value = 0; value <= 0x24f; value += 1) {
      const character = String.fromCodePoint(value);
      const shown = value <= 0x1f || punctuation.includes(character) ? "_" : character;
      sameSpelling(windowsSafeFileName(`x${character}y`, ""), `x${shown}y`, `stem, U+${value.toString(16)}`);
      sameSpelling(windowsSafeFileName("a", `.${character}z`), `a.${shown}z`, `extension, U+${value.toString(16)}`);
    }
  });
});

describe("EdgeCaseTests.swift (names of source files)", () => {
  test("forbidden characters in the source name are replaced in the copy's name", () => {
    sameSpelling(plannedName(decomposed("보고서: 최종?.txt")), "보고서_ 최종_.txt");
    sameSpelling(plannedName('a\tb\nc\\d"e|f*g<h>i.txt'), "a_b_c_d_e_f_g_h_i.txt");
  });

  test("an extension with forbidden characters is cleaned too", () => {
    sameSpelling(plannedName("Q&A 2024.1분기?"), "Q&A 2024.1분기_");
    sameSpelling(plannedName("note.a:b"), "note.a_b");
  });

  test("reserved Windows names are escaped", () => {
    sameSpelling(plannedName("CON.txt"), "_CON.txt");
    sameSpelling(plannedName("aux"), "_aux");
  });

  test("names of only dots and spaces fall back to 파일", () => {
    sameSpelling(plannedName("..."), "파일");
    sameSpelling(plannedName(" .txt"), "파일.txt");
    sameSpelling(plannedName(".bashrc"), ".bashrc");
  });

  test("(n) goes before the last extension of the cleaned name", () => {
    // The macOS app numbers a copy next to an existing file from (1); in one ZIP the second name is (2).
    for (const [name, expected] of [
      ["a.tar.gz", "a.tar (2).gz"],
      [".bashrc", ".bashrc (2)"],
      ["README", "README (2)"],
      ["note.a_b", "note (2).a_b"]
    ]) {
      sameSpelling(numberedName(plannedName(name), 2, false), expected);
    }
  });

  test("a long name is kept whole: 251 syllables + .txt", () => {
    // The macOS app let APFS refuse names over 255 UTF-16 units; the web version keeps the name and warns (plan.js).
    const longest = "가".repeat(251);
    sameSpelling(plannedName(`${longest}.txt`), `${longest}.txt`);
    sameSpelling(plannedName(`${"가".repeat(300)}.txt`), `${"가".repeat(300)}.txt`);
  });
});

describe("SwiftPitfallTests.swift (names compared by their code points)", () => {
  const composedName = "\ud55c\uae00.txt";
  const decomposedName = "\u1112\u1161\u11ab\u1100\u1173\u11af.txt";

  test("the literals in the test sources are NFC, and decomposed() really decomposes", () => {
    assert.deepEqual([..."한글.txt"].map((c) => c.codePointAt(0)), [0xd55c, 0xae00, 0x2e, 0x74, 0x78, 0x74]);
    assert.deepEqual(
      [...new TextEncoder().encode("한글 사본.txt")],
      [0xed, 0x95, 0x9c, 0xea, 0xb8, 0x80, 0x20, 0xec, 0x82, 0xac, 0xeb, 0xb3, 0xb8, 0x2e, 0x74, 0x78, 0x74]
    );
    sameSpelling("한글.txt", composedName);
    sameSpelling(decomposed("한글.txt"), decomposedName);
    sameSpelling(decomposed("각"), "\u1100\u1161\u11a8");
    sameSpelling(decomposed("가"), "\u1100\u1161");
  });

  test("dots, spaces and forbidden characters that carry a combining mark are still found", () => {
    assert.deepEqual(splitFileName("a.\u0301txt"), { stem: "a", extension: ".\u0301txt" });
    sameSpelling(windowsSafeFileName("a:\u0301b", ".txt"), "a_\u0301b.txt");
    sameSpelling(windowsSafeFileName("x\r\ny", ".txt"), "x__y.txt");
  });

  test("isNfcName tells NFC from NFD", () => {
    assert.ok(isNfcName(composedName));
    assert.ok(!isNfcName(decomposedName));
    assert.ok(isNfcName("report (1).txt"));
    assert.ok(isNfcName(""));
    assert.ok(!isNfcName("\uac00\u11a8"), "a syllable followed by a final consonant is not NFC");
    assert.ok(isNfcName("\uac01"));
  });

  test("the reserved-name check looks at code points", () => {
    sameSpelling(windowsSafeStem("CON.\u0301x"), "_CON.\u0301x");
    sameSpelling(windowsSafeStem("CON\u0301"), "CO\u0143");
    sameSpelling(windowsSafeStem("COM1\u0301"), "COM1\u0301");
    sameSpelling(windowsSafeStem("NUL \u0301"), "NUL \u0301");
    sameSpelling(windowsSafeStem("\ufeffCON\ufeff"), "_CON");
    sameSpelling(windowsSafeStem("CON\u00a0"), "_CON");
    sameSpelling(windowsSafeStem("CON\u0085"), "CON\u0085");
    sameSpelling(windowsSafeStem("\uff23\uff2f\uff2e"), "\uff23\uff2f\uff2e");
    sameSpelling(windowsSafeStem("com²"), "_com²");
    sameSpelling(windowsSafeStem("COM0"), "COM0");
  });

  test("PublicAPITests: the already-fine check compares spellings, not canonical equivalence", () => {
    const { stem, extension } = splitFileName(decomposedName);
    const compatibleName = windowsSafeFileName(stem, extension);
    assert.notStrictEqual(compatibleName, decomposedName);
    sameSpelling(compatibleName, composedName);
    assert.notStrictEqual("report.txt", "Report.txt");
    assert.notStrictEqual("\u00e9", "e\u0301");
  });
});

describe("PlatformPinTests.swift (what the rules rely on)", () => {
  // Labelled NFC cases with the result of JavaScript's normalize("NFC") (Node 22). Copied from the Swift test.
  const normalizationCases = [
    ["ascii", "0072 0065 0070 006F 0072 0074 0020 0028 0031 0029 002E 0074 0078 0074", "0072 0065 0070 006F 0072 0074 0020 0028 0031 0029 002E 0074 0078 0074"],
    ["hangul NFC stays", "D55C AE00 0020 C0AC BCF8 002E 0074 0078 0074", "D55C AE00 0020 C0AC BCF8 002E 0074 0078 0074"],
    ["hangul NFD composes", "1112 1161 11AB 1100 1173 11AF 0020 1109 1161 1107 1169 11AB 002E 0074 0078 0074", "D55C AE00 0020 C0AC BCF8 002E 0074 0078 0074"],
    ["first syllable L+V", "1100 1161", "AC00"],
    ["last syllable L+V+T", "1112 1175 11C2", "D7A3"],
    ["LV syllable + T", "AC00 11A8", "AC01"],
    ["LV syllable + last T", "D788 11C2", "D7A3"],
    ["LVT syllable + T does not compose", "AC01 11A8", "AC01 11A8"],
    ["L alone", "1100", "1100"],
    ["V alone", "1161", "1161"],
    ["T alone", "11A8", "11A8"],
    ["L + L + V", "1100 1100 1161", "1100 AC00"],
    ["L + V + V", "1100 1161 1161", "AC00 1161"],
    ["L + T (no V)", "1100 11A8", "1100 11A8"],
    ["L + V + U+11A7 (not a T)", "1100 1161 11A7", "AC00 11A7"],
    ["L + V + old T U+11C3", "1100 1161 11C3", "AC00 11C3"],
    ["L + old V U+1176", "1100 1176", "1100 1176"],
    ["old L U+1113 + V", "1113 1161", "1113 1161"],
    ["old L U+1113 + V U+1175", "1113 1175", "1113 1175"],
    ["L U+1112 + old V U+1176", "1112 1176", "1112 1176"],
    ["choseong filler + V", "115F 1161", "115F 1161"],
    ["L + jungseong filler", "1100 1160", "1100 1160"],
    ["Jamo Extended-A L + V", "A960 1161", "A960 1161"],
    ["L + Jamo Extended-B V", "1100 D7B0", "1100 D7B0"],
    ["LV + Jamo Extended-B T", "AC00 D7CB", "AC00 D7CB"],
    ["L + combining mark + V (blocked)", "1100 0301 1161", "1100 0301 1161"],
    ["LV + combining mark + T (blocked)", "AC00 0301 11A8", "AC00 0301 11A8"],
    ["compatibility jamo stay", "3131 314F 3134", "3131 314F 3134"],
    ["halfwidth jamo stay", "FFA1 FFC2", "FFA1 FFC2"],
    ["latin e + acute", "0063 0061 0066 0065 0301 002E 0074 0078 0074", "0063 0061 0066 00E9 002E 0074 0078 0074"],
    ["latin precomposed stays", "0063 0061 0066 00E9 002E 0074 0078 0074", "0063 0061 0066 00E9 002E 0074 0078 0074"],
    ["mark reordering", "0071 0307 0323", "0071 0323 0307"],
    ["mark reordering reversed", "0071 0323 0307", "0071 0323 0307"],
    ["two marks compose in order", "0061 030A 0301", "01FB"],
    ["singleton OHM SIGN", "2126", "03A9"],
    ["singleton ANGSTROM SIGN", "212B", "00C5"],
    ["singleton KELVIN SIGN", "212A", "004B"],
    ["CJK compatibility ideograph", "F900", "8C48"],
    ["CJK compatibility supplement", "2F800", "4E3D"],
    ["composition exclusion DEVANAGARI QA", "0958", "0915 093C"],
    ["composition exclusion stays decomposed", "0915 093C", "0915 093C"],
    ["Hebrew exclusion U+FB1D", "FB1D", "05D9 05B4"],
    ["Tibetan U+0F73 after a mark", "0061 0320 0F73", "0061 0F71 0F72 0320"],
    ["U+0344 non-starter decomposition", "0344", "0308 0301"],
    ["less-than + combining solidus composes", "0061 003C 0338 0062", "0061 226E 0062"],
    ["emoji with ZWJ untouched", "1F468 200D 1F469 200D 1F467", "1F468 200D 1F469 200D 1F467"],
    ["NUL is kept", "0041 0000 1100 1161", "0041 0000 AC00"],
    ["empty", "-", "-"]
  ];

  test('normalize("NFC") gives the results the Swift Core pins', () => {
    for (const [label, input, expected] of normalizationCases) {
      sameSpelling(fromHex(input).normalize("NFC"), fromHex(expected), label);
    }
  });

  test("NFC composes every modern Hangul syllable, from L V (T) and from LV T", () => {
    const wrong = [];
    for (let value = 0xac00; value <= 0xd7a3; value += 1) {
      const composed = String.fromCharCode(value);
      if (decomposed(composed).normalize("NFC") !== composed || composed.normalize("NFC") !== composed) {
        wrong.push(value.toString(16));
      }
      const finalIndex = (value - 0xac00) % 28;
      if (finalIndex !== 0) {
        const mixed = String.fromCharCode(value - finalIndex, 0x11a7 + finalIndex);
        if (mixed.normalize("NFC") !== composed || isNfcName(mixed)) {
          wrong.push(`LV+T ${value.toString(16)}`);
        }
      }
    }
    assert.deepEqual(wrong, []);
  });

  test("uppercasing never turns another letter into a reserved device name", () => {
    const alphabet = new Set([..."CONPRAUXLMT123456789\u00b9\u00b2\u00b3"].map((c) => c.codePointAt(0)));
    const intruders = [];
    for (let value = 0x80; value <= 0x10ffff; value += 1) {
      if ((value >= 0xd800 && value <= 0xdfff) || alphabet.has(value)) {
        continue;
      }
      const upper = String.fromCodePoint(value).toUpperCase();
      if ([...upper].every((c) => alphabet.has(/** @type {number} */ (c.codePointAt(0))))) {
        intruders.push(value.toString(16));
      }
    }
    assert.deepEqual(intruders, []);
  });
});

describe("fixFileName: the reasons shown in the table", () => {
  const codes = (name) => fixFileName(name).reasons.map((reason) => reason.code);

  test("the name is always the macOS app's name", () => {
    const samples = [
      decomposed("홍길동_레포트_진짜최종.hwp"),
      "보고서: 최종?.txt",
      "CON.txt",
      "...",
      " .txt",
      "x\u3000..",
      "a.\u00a0.txt",
      "café\u0301.txt",
      "",
      ".bashrc"
    ];
    for (const sample of samples) {
      sameSpelling(fixFileName(sample).name, plannedName(sample), hex(sample));
    }
  });

  test("an NFD Korean name: the number of syllables written as jamo", () => {
    assert.deepEqual(fixFileName(decomposed("홍길동_레포트.hwp")).reasons, [{ code: "jamo", count: 6 }]);
    assert.deepEqual(fixFileName(`${decomposed("한")}글.txt`).reasons, [{ code: "jamo", count: 1 }]);
    assert.deepEqual(fixFileName("\uac00\u11a8.txt").reasons, [{ code: "jamo", count: 1 }], "LV + T");
    assert.deepEqual(fixFileName(`자료${decomposed(".한글")}`).reasons, [{ code: "jamo", count: 2 }], "in the extension");
  });

  test("other NFC changes are reported apart from Hangul", () => {
    assert.deepEqual(codes("cafe\u0301.txt"), ["nfc"]);
    assert.deepEqual(codes(`${decomposed("한글")}e\u0301.txt`), ["jamo", "nfc"]);
    assert.deepEqual(codes("\u212a.txt"), ["nfc"]);
  });

  test("forbidden characters, counted in the stem and the extension", () => {
    assert.deepEqual(fixFileName("보고서: 최종?.txt").reasons, [{ code: "forbidden", count: 2 }]);
    assert.deepEqual(fixFileName("a.b|c").reasons, [{ code: "forbidden", count: 1 }]);
    assert.deepEqual(fixFileName("bell\u0007.txt").reasons, [{ code: "forbidden", count: 1 }]);
  });

  test("reserved names, trailing dots and spaces, leading spaces, empty names", () => {
    assert.deepEqual(codes("CON.txt"), ["reserved"]);
    assert.deepEqual(codes("보고서. .hwp"), ["trailing"]);
    assert.deepEqual(codes("file."), ["trailing"]);
    assert.deepEqual(codes("a.txt "), ["trailing"]);
    assert.deepEqual(codes("  앞 공백.pdf"), ["leading-space"]);
    assert.deepEqual(codes("..."), ["trailing", "empty"]);
    assert.deepEqual(codes(" .txt"), ["leading-space", "trailing", "empty"]);
    assert.deepEqual(codes("nul .txt"), ["trailing", "reserved"]);
  });

  test("a name that is already fine has no reasons", () => {
    for (const name of ["보고서.hwp", "report (1).txt", ".bashrc", "_CON.txt", "파일", "a.tar.gz"]) {
      assert.deepEqual(fixFileName(name), { name, reasons: [] });
    }
  });

  test("random names: the name matches the original rules and reasons appear exactly when it changes", () => {
    const alphabet = [
      "a", "Z", ".", " ", "_", "\u3000", "\u00a0", "\ufeff", "\u0085", ":", "?", "\\", "/", "\u0000", "\u001f", "\r",
      "\u1100", "\u1112", "\u1161", "\u1175", "\u11a8", "\u11c2", "\u11a7", "\uac00", "\ud7a3", "\uac01", "\u0301",
      "\u0338", "<", "C", "O", "N", "L", "P", "T", "1", "\u00b9", "\u212a", "\u{1F600}", "가", "한"
    ];
    let seed = 1;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 50000; round += 1) {
      const length = Math.floor(random() * 8);
      const name = Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
      const result = fixFileName(name);
      sameSpelling(result.name, plannedName(name), hex(name));
      assert.equal(result.reasons.length > 0, result.name !== name, `${hex(name)} → ${hex(result.name)} ${JSON.stringify(result.reasons)}`);
    }
  });
});

describe("countDecomposedSyllables and jamoSegments", () => {
  test("counts what NFC composes, nothing else", () => {
    assert.equal(countDecomposedSyllables(decomposed("한글 파일.txt")), 4);
    assert.equal(countDecomposedSyllables("한글"), 0);
    assert.equal(countDecomposedSyllables("\u1100\u0301\u1161"), 0, "blocked by a combining mark");
    assert.equal(countDecomposedSyllables("\uac01\u11a8"), 0, "LVT + T does not compose");
    assert.equal(countDecomposedSyllables("\u1100\u1100\u1161"), 1);
    assert.equal(countDecomposedSyllables("\u1113\u1161"), 0, "old initial");
  });

  test("agrees with NFC on every syllable and every LV + T pair", () => {
    for (let value = 0xac00; value <= 0xd7a3; value += 1) {
      const syllable = String.fromCharCode(value);
      assert.equal(countDecomposedSyllables(decomposed(syllable)), 1);
      assert.equal(countDecomposedSyllables(syllable), 0);
    }
  });

  test("segments for highlighting keep the text as written and show it as Windows does", () => {
    const name = `${decomposed("홍길동")}_report_${decomposed("최종")}.hwp`;
    assert.deepEqual(jamoSegments(name), [
      { text: decomposed("홍길동"), display: "ㅎㅗㅇㄱㅣㄹㄷㅗㅇ", decomposed: true },
      { text: "_report_", display: "_report_", decomposed: false },
      { text: decomposed("최종"), display: "ㅊㅚㅈㅗㅇ", decomposed: true },
      { text: ".hwp", display: ".hwp", decomposed: false }
    ]);
    assert.deepEqual(jamoSegments("이미 NFC.pdf"), [{ text: "이미 NFC.pdf", display: "이미 NFC.pdf", decomposed: false }]);
    assert.deepEqual(jamoSegments(""), []);
    assert.equal(jamoSegments(name).map((segment) => segment.text).join(""), name);
  });
});
