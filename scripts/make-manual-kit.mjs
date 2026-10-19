#!/usr/bin/env node
// Makes the files for the checks only a person can do (docs/manual-checks.md): the two ZIPs the site would give for a
// handful of Mac-style names, to open on a Windows PC, and the same files with the names a Mac gives them, to put
// into the site before attaching its ZIP to a mail on the web. The ZIPs are made with the site's own code.
//
//   npm run manual-kit                      # into results/manual-kit/
//   node scripts/make-manual-kit.mjs folder
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { replaceNonCp949 } from "../src/lib/cp949.js";
import { makePlan } from "../src/lib/plan.js";
import { createZip } from "../src/lib/zip-write.js";
import { inspectZip } from "./zip-inspect.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = resolve(process.argv[2] ?? join(root, "results", "manual-kit"));
const nfd = (text) => text.normalize("NFD");
const time = Date.UTC(2026, 9, 1, 3, 0, 0);

// Names as a Mac saves them: Hangul split into jamo (NFD), characters and a name Windows refuses, a folder, a long
// name, and an emoji, which the CP949 ZIP cannot write.
const samples = [
  [`${nfd("과제")}/${nfd("1주차")}/${nfd("보고서")}.hwp`, "hwp"],
  [nfd("홍길동_레포트_진짜최종.hwp"), "report"],
  [nfd("2026학년도 1학기 기말 레포트 - 김철수.docx"), "docx"],
  [`${nfd("보고서")}: ${nfd("최종")}?.pdf`, "pdf"],
  ["CON.txt", "con"],
  [`${nfd("사진")}😀.jpg`, "jpg"]
];

const plan = makePlan(
  samples.map(([path, text]) => ({ path: path.split("/"), blob: new Blob([text]), lastModified: time })),
  { cp949: true, replaceNonCp949 }
);
const utf8 = new Uint8Array(await (await createZip(plan.entries)).arrayBuffer());
const cp949 = new Uint8Array(await (await createZip(plan.cp949Entries ?? [], { encoding: "cp949" })).arrayBuffer());
for (const [name, bytes, encoding] of [["fixed-files.zip", utf8, "utf8"], ["fixed-files-cp949.zip", cp949, "cp949"]]) {
  const report = inspectZip(bytes, { encoding });
  if (!report.ok) {
    throw new Error(`${name} does not pass the ZIP inspector: ${report.errors.join("; ")}`);
  }
}

// Only what this script writes is replaced; anything else in the folder stays.
const outputs = ["fixed-files.zip", "fixed-files-cp949.zip", "expected-names.txt", "mac-names"];
for (const name of outputs) {
  rmSync(join(out, name), { recursive: true, force: true });
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "fixed-files.zip"), utf8);
writeFileSync(join(out, "fixed-files-cp949.zip"), cp949);
// The same files under the names a Mac gives them (APFS keeps the decomposed form as written).
for (const [path, text] of samples) {
  const file = join(out, "mac-names", ...path.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  utimesSync(file, time / 1000, time / 1000);
}
const list = (entries) => entries.map((entry) => `  ${entry.name}`).join("\n");
writeFileSync(
  join(out, "expected-names.txt"),
  `압축을 풀었을 때 보여야 하는 이름 (docs/manual-checks.md)\n\n` +
    `fixed-files.zip\n${list(plan.entries)}\n\n` +
    `fixed-files-cp949.zip (한국어 Windows에서)\n${list(plan.cp949Entries ?? [])}\n\n` +
    `자음·모음이 풀린 이름(ㅎㅗㅇ...)이나 알아볼 수 없는 글자(怨쇱젣 같은 것)가 보이면 실패입니다.\n`
);
console.log(`Wrote ${out.startsWith(root) ? relative(root, out) : out}/: fixed-files.zip (${utf8.length} bytes), fixed-files-cp949.zip (${cp949.length} bytes), mac-names/, expected-names.txt`);
