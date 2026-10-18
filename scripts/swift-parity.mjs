#!/usr/bin/env node
// Differential test against the macOS app itself: compiles its Naming.swift and JavaScriptText.swift with a small
// driver, feeds the same names to the Swift code and to src/lib/naming.js, and compares the results code point for
// code point. Needs macOS with Xcode (swiftc) and git; not part of `npm test`.
//
//   npm run test:swift-parity                          # clones github.com/hyunseop827/hangeul-filename-fixer
//   npm run test:swift-parity -- --repo ../hangeul-filename-fixer
//
// Compared per name: windowsSafeFileName(splitFileName(name)), isNfcName(name) and decomposedDisplayName(name).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decomposedDisplayName, isNfcName, splitFileName, windowsSafeFileName } from "../src/lib/naming.js";

const repoArgument = process.argv.indexOf("--repo");
const work = mkdtempSync(join(tmpdir(), "hff-swift-parity-"));

try {
  let repo;
  if (repoArgument >= 0) {
    repo = resolve(process.argv[repoArgument + 1]);
  } else {
    repo = join(work, "app");
    execFileSync("git", ["clone", "--quiet", "--depth", "1", "https://github.com/hyunseop827/hangeul-filename-fixer", repo], { stdio: "inherit" });
  }
  const core = join(repo, "Sources", "HangeulFilenameFixerCore");
  const commit = execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();

  const driver = join(work, "main.swift");
  writeFileSync(
    driver,
    `import Foundation
func parse(_ line: Substring) -> String {
	if line == "-" { return "" }
	return String(String.UnicodeScalarView(line.split(separator: " ").map { Unicode.Scalar(UInt32($0, radix: 16)!)! }))
}
func show(_ text: String) -> String {
	text.unicodeScalars.isEmpty ? "-" : text.unicodeScalars.map { String($0.value, radix: 16) }.joined(separator: " ")
}
var output = ""
while let line = readLine(strippingNewline: true) {
	let name = parse(Substring(line))
	let parts = splitFileName(name)
	output += show(windowsSafeFileName(stem: parts.stem, extension: parts.extension)) + "\\t" + (isNFCName(name) ? "1" : "0") + "\\t" + show(decomposedDisplayName(name)) + "\\n"
}
FileHandle.standardOutput.write(output.data(using: .utf8)!)
`
  );
  const binary = join(work, "parity");
  execFileSync("swiftc", ["-O", "-module-name", "Parity", join(core, "Naming.swift"), join(core, "JavaScriptText.swift"), driver, "-o", binary], { stdio: "inherit" });

  const names = corpus();
  const show = (text) => (text.length === 0 ? "-" : [...text].map((character) => character.codePointAt(0)?.toString(16)).join(" "));
  const input = names.map(show).join("\n") + "\n";
  const swift = execFileSync(binary, { input, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 }).split("\n");

  const mismatches = [];
  names.forEach((name, index) => {
    const { stem, extension } = splitFileName(name);
    const javaScript = `${show(windowsSafeFileName(stem, extension))}\t${isNfcName(name) ? "1" : "0"}\t${show(decomposedDisplayName(name))}`;
    if (javaScript !== swift[index]) {
      mismatches.push({ name: show(name), javaScript, swift: swift[index] });
    }
  });

  console.log(`Swift Core at ${commit}: ${names.length} names compared, ${mismatches.length} differ.`);
  for (const mismatch of mismatches.slice(0, 20)) {
    console.log(`  ${mismatch.name}\n    js:    ${mismatch.javaScript}\n    swift: ${mismatch.swift}`);
  }
  process.exitCode = mismatches.length === 0 ? 0 : 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** Every code point alone and between letters, then random names built from the characters the rules care about. */
function corpus() {
  const names = [];
  for (let value = 0; value <= 0x10ffff; value += value < 0x3000 ? 1 : value < 0x10000 ? 7 : 997) {
    if (value >= 0xd800 && value <= 0xdfff) {
      continue;
    }
    const character = String.fromCodePoint(value);
    names.push(character, `a${character}.txt`, `CON${character}`, `x.${character}`);
  }

  const alphabet = [
    ..."aZ._ -:?\\/<>|*\"CONPRAUXLMT0123456789",
    "¹", "²", "³", "⁴", "　", " ", "﻿", "\u0085", "​", " ", "\u0000", "\u001f", "\r", "\n", "\t",
    "ᄀ", "ᄒ", "ᄓ", "ᅟ", "ᅠ", "ᅡ", "ᅵ", "ᅶ", "ᆧ", "ᆨ", "ᇂ", "ᇃ",
    "가", "각", "히", "힣", "ꥠ", "ힰ", "ퟋ", "ㄱ", "ㅏ",
    "́", "̇", "̣", "̸", "̊", "̈́", "ཱི", "क़", "K", "Ω", "豈", "\u{2f800}",
    "İ", "ß", "Σ", "\u{1F600}", "‍", "가", "한", "글", "é", "e"
  ];
  let seed = 20261018;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let round = 0; round < 300000; round += 1) {
    const length = Math.floor(random() * 10);
    names.push(Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join(""));
  }
  return names;
}
