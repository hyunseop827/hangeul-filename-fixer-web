import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { replaceNonCp949 } from "../src/lib/cp949.js";
import { comparisonKey, makePlan, uniqueNames, windowsPathWarningLength } from "../src/lib/plan.js";
import { decomposed, sameSpelling } from "./support.js";

/** A file item at `path` ("a/b/c.txt"). */
const file = (path, extra = {}) => ({ path: path.split("/"), blob: new Blob(["x"]), lastModified: 1_700_000_000_000, ...extra });
const folder = (path, extra = {}) => ({ path: path.split("/"), isDirectory: true, ...extra });
const fixedPaths = (plan) => plan.rows.filter((row) => !row.excluded).map((row) => row.fixedPath);

describe("makePlan", () => {
  test("an NFD name becomes NFC; a fine name is unchanged", () => {
    const plan = makePlan([file(decomposed("홍길동_레포트.hwp")), file("report.pdf")]);

    sameSpelling(plan.rows[0].fixedPath ?? "", "홍길동_레포트.hwp");
    assert.deepEqual(plan.rows[0].reasons, [{ code: "jamo", count: 6 }]);
    assert.equal(plan.rows[1].fixedPath, "report.pdf");
    assert.deepEqual(plan.rows[1].reasons, []);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["홍길동_레포트.hwp", "report.pdf"]);
  });

  test("names that become the same are numbered (2), (3) in the order they came", () => {
    const plan = makePlan([file(decomposed("과제.docx")), file("과제.docx"), file(decomposed("과제.docx")), file("과제.DOCX")]);

    assert.deepEqual(fixedPaths(plan), ["과제 (2).docx", "과제.docx", "과제 (3).docx", "과제 (4).DOCX"]);
    assert.deepEqual(plan.rows[0].reasons, [{ code: "jamo", count: 2 }, { code: "collision", number: 2 }]);
    assert.deepEqual(plan.rows[3].reasons, [{ code: "collision", number: 4 }], "letter case is ignored, as on Windows");
  });

  test("a numbered name never takes a name another file has of its own", () => {
    const plan = makePlan([file("a.txt"), file(decomposed("a.txt")), file("A.txt"), file("a (2).txt")]);
    assert.deepEqual(fixedPaths(plan), ["a.txt", "a (3).txt", "A (4).txt", "a (2).txt"]);
    assert.deepEqual(fixedPaths(makePlan([file(decomposed("가.txt")), file("가 (2).txt"), file("가.txt")])), ["가 (3).txt", "가 (2).txt", "가.txt"]);
  });

  test("forbidden characters can make two names collide; a name that was already fine keeps it", () => {
    const plan = makePlan([file("보고서:최종.hwp"), file("보고서?최종.hwp"), file("보고서_최종.hwp")]);
    assert.deepEqual(fixedPaths(plan), ["보고서_최종 (2).hwp", "보고서_최종 (3).hwp", "보고서_최종.hwp"]);
  });

  test("folders keep their structure and their names get the same rules", () => {
    const plan = makePlan([
      file(`${decomposed("과제")}/${decomposed("1주차")}/보고서.hwp`),
      file(`${decomposed("과제")}/${decomposed("1주차")}/CON.txt`),
      file(`${decomposed("과제")}/요약. `),
      folder(`${decomposed("과제")}/빈 폴더`)
    ]);

    assert.deepEqual(fixedPaths(plan), ["과제", "과제/1주차", "과제/1주차/보고서.hwp", "과제/1주차/_CON.txt", "과제/요약", "과제/빈 폴더"]);
    assert.deepEqual(
      plan.entries.map((entry) => entry.name),
      ["과제/", "과제/1주차/", "과제/1주차/보고서.hwp", "과제/1주차/_CON.txt", "과제/요약", "과제/빈 폴더/"]
    );
    assert.deepEqual(plan.rows.map((row) => row.depth), [0, 1, 2, 2, 1, 1]);
    assert.deepEqual(plan.rows[0].reasons, [{ code: "jamo", count: 2 }]);
    assert.equal(plan.rows[2].originalPath, `${decomposed("과제")}/${decomposed("1주차")}/보고서.hwp`);
  });

  test("one folder spelled in NFC and NFD is one folder; two folders that only end up alike stay apart", () => {
    const merged = makePlan([file(`자료/a.txt`), file(`${decomposed("자료")}/a.txt`), file(`자료/b.txt`)]);
    assert.deepEqual(fixedPaths(merged), ["자료", "자료/a.txt", "자료/a (2).txt", "자료/b.txt"]);

    const apart = makePlan([file("보고서:최종/a.txt"), file("보고서?최종/a.txt"), file("Data/x"), file("data/y")]);
    assert.deepEqual(fixedPaths(apart), ["보고서_최종", "보고서_최종/a.txt", "보고서_최종 (2)", "보고서_최종 (2)/a.txt", "Data", "Data/x", "data (2)", "data (2)/y"]);
  });

  test("a file and a folder with the same name: the folder is numbered after its name, the file before its extension", () => {
    const plan = makePlan([file("v1.2"), file("v1.2/readme.txt")]);
    assert.deepEqual(fixedPaths(plan), ["v1.2", "v1.2 (2)", "v1.2 (2)/readme.txt"]);
  });

  test("macOS metadata is left out and shown as such", () => {
    const plan = makePlan([
      file("사진/.DS_Store"),
      file("사진/._a.jpg"),
      file("사진/a.jpg"),
      file("사진/Icon\r"),
      file("__MACOSX/사진/._a.jpg"),
      file("__MACOSX/사진/._b.jpg")
    ]);

    assert.deepEqual(fixedPaths(plan), ["사진", "사진/a.jpg"]);
    assert.deepEqual(
      plan.rows.filter((row) => row.excluded).map((row) => [row.originalPath, row.excluded]),
      [
        ["사진/.DS_Store", { code: "mac-metadata", hidden: 0 }],
        ["사진/._a.jpg", { code: "mac-metadata", hidden: 0 }],
        ["사진/Icon\r", { code: "mac-metadata", hidden: 0 }],
        ["__MACOSX", { code: "mac-metadata", hidden: 3 }]
      ]
    );
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["사진/", "사진/a.jpg"]);
  });

  test("encrypted or damaged ZIP entries are left out and shown", () => {
    const plan = makePlan([file("secret.txt", { error: "encrypted" }), file("ok.txt")]);
    assert.deepEqual(plan.rows[0].excluded, { code: "encrypted" });
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["ok.txt"]);
  });

  test("long paths are warned about and kept whole", () => {
    const deep = `${"폴더".repeat(50)}/${"가".repeat(120)}.hwp`;
    const plan = makePlan([file(deep), file(`${"나".repeat(260)}.txt`)]);
    const long = plan.rows.find((row) => row.fixedName?.startsWith("가"));
    assert.ok(long?.fixedPath && long.fixedPath.length > windowsPathWarningLength);
    assert.deepEqual(long?.warnings, [{ code: "path-long", length: 225 }]);
    assert.deepEqual(plan.rows.at(-1)?.warnings, [{ code: "name-long", length: 264 }, { code: "path-long", length: 264 }]);
  });

  test("times: a file keeps its own, a folder without one takes its newest content's", () => {
    const plan = makePlan([file("a/x.txt", { lastModified: 1000 }), file("a/b/y.txt", { lastModified: 5000 }), folder("c")], { now: 9999 });
    const times = Object.fromEntries(plan.entries.map((entry) => [entry.name, entry.lastModified]));
    assert.deepEqual(times, { "a/": 5000, "a/x.txt": 1000, "a/b/": 5000, "a/b/y.txt": 5000, "c/": 9999 });
  });

  test("entries carry the file's data, or the raw ZIP entry", () => {
    const blob = new Blob(["data"]);
    const raw = /** @type {any} */ ({ marker: true });
    const plan = makePlan([{ path: ["a.txt"], blob }, { path: ["b.txt"], raw, size: 3 }]);
    assert.equal(plan.entries[0].blob, blob);
    assert.equal(plan.entries[1].raw, raw);
    assert.equal(plan.rows[1].size, 3);
  });
});

describe("folders nested very deep", () => {
  /** `count` folders, one inside the other: ["a", "a", "a"]. */
  const nested = (count) => Array(count).fill("a");

  test("256 folders are taken; the next one is left out with what is in it, whatever names it", () => {
    const plan = makePlan([
      { path: [...nested(256), "in the last folder.txt"] },
      { path: [...nested(257), "one too deep.txt"] },
      { path: nested(257), isDirectory: true },
      { path: [...nested(300), "far below.txt"] },
      { path: nested(300), isDirectory: true },
      { path: ["top.txt"] }
    ]);

    assert.deepEqual(plan.rows.map((row) => [row.originalPath, row.depth, row.excluded]), [
      ...nested(256).map((_name, index) => [nested(index + 1).join("/"), index, null]),
      [`${nested(256).join("/")}/in the last folder.txt`, 256, null],
      [nested(257).join("/"), 256, { code: "too-deep" }],
      ["top.txt", 0, null]
    ]);
    assert.equal(plan.entries.length, 258);
  });

  const deep = nested(3_000);
  const shapes = {
    "named by a file's path": [{ path: [...deep, "f.txt"] }],
    "with an entry for each folder": deep.map((_name, index) => ({ path: deep.slice(0, index + 1), isDirectory: true })),
    "with an entry and a time for each folder": deep.map((_name, index) => ({ path: deep.slice(0, index + 1), isDirectory: true, lastModified: 0 })),
    "in __MACOSX": [{ path: ["__MACOSX", ...deep, "f.txt"] }],
    'in the "._" twin of a file': [{ path: ["x"] }, { path: ["._x", ...deep, "f.txt"] }],
    "below a name that leaves no room for them in a ZIP": [{ path: ["x".repeat(65_530), ...deep, "f.txt"] }]
  };
  for (const [shape, items] of Object.entries(shapes)) {
    test(`3,000 folders ${shape} get a list`, () => {
      assert.ok(makePlan(items).rows.at(-1)?.excluded);
    });
  }
});

describe("makePlan with the CP949 option", () => {
  test("names CP949 cannot spell get _ in the CP949 archive only, with a warning", () => {
    const plan = makePlan([file("사진😀.jpg"), file("한글.txt")], { cp949: true, replaceNonCp949 });

    assert.deepEqual(plan.cp949Entries?.map((entry) => entry.name), ["사진_.jpg", "한글.txt"]);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["사진😀.jpg", "한글.txt"]);
    assert.deepEqual(plan.rows[0].warnings, [{ code: "cp949-replaced", characters: ["😀"] }]);
    assert.equal(plan.rows[0].cp949Path, "사진_.jpg");
  });

  test("names that only collide in CP949 are numbered there", () => {
    const plan = makePlan([file("😀.txt"), file("😃.txt"), file("_.txt")], { cp949: true, replaceNonCp949 });
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["😀.txt", "😃.txt", "_.txt"]);
    assert.deepEqual(plan.cp949Entries?.map((entry) => entry.name), ["_ (2).txt", "_ (3).txt", "_.txt"]);
    assert.deepEqual(plan.rows[1].warnings, [
      { code: "cp949-replaced", characters: ["😃"] },
      { code: "cp949-collision", number: 3 }
    ]);
  });

  test("folders are renamed in both archives", () => {
    const plan = makePlan([file(`café/${decomposed("문서")}.hwp`)], { cp949: true, replaceNonCp949 });
    assert.deepEqual(plan.cp949Entries?.map((entry) => entry.name), ["caf_/", "caf_/문서.hwp"]);
    assert.deepEqual(plan.entries.map((entry) => entry.name), ["café/", "café/문서.hwp"]);
  });

  test("the option needs the CP949 table to be passed in", () => {
    assert.throws(() => makePlan([file("a.txt")], { cp949: true }));
  });
});

describe("uniqueNames and comparisonKey", () => {
  test("case is folded the way NTFS folds it", () => {
    assert.equal(comparisonKey("Report.TXT"), comparisonKey("report.txt"));
    assert.notEqual(comparisonKey("straße"), comparisonKey("STRASSE"), "ß is not SS for Windows");
    assert.equal(comparisonKey("σ"), comparisonKey("ς"));
    assert.notEqual(comparisonKey("한글"), comparisonKey(decomposed("한글")));
  });

  test("numbers skip every name in use", () => {
    const names = (list) => uniqueNames(list.map((name) => ({ name, isDirectory: false, unchanged: true }))).map((entry) => entry.name);
    assert.deepEqual(names(["a.txt", "a.txt", "a (2).txt", "a.txt"]), ["a.txt", "a (3).txt", "a (2).txt", "a (4).txt"]);
    assert.deepEqual(names([".bashrc", ".bashrc"]), [".bashrc", ".bashrc (2)"]);
  });
});
