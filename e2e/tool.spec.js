// The tool page end to end: files in (picker, folder picker, drop, ZIP), table, ZIP out, and the downloaded ZIP
// checked byte by byte with scripts/zip-inspect.mjs.
import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectZip } from "../scripts/zip-inspect.mjs";
import { encodeCp949 } from "../src/lib/cp949.js";
import { buildRawZip } from "../test/rawzip.js";

const nfd = (text) => text.normalize("NFD");
const file = (name, text = name) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });

/** @type {Array<{ url: string }> | undefined} */
let requests;
/** @type {string[]} */
let errors;

test.beforeEach(async ({ page, baseURL }) => {
  requests = [];
  errors = [];
  page.on("request", (request) => requests.push({ url: request.url() }));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  expect(baseURL).toBeTruthy();
});

test.afterEach(async ({ baseURL }, testInfo) => {
  if (testInfo.status === "skipped" || !requests) {
    return;
  }
  // Nothing leaves the page: every request goes to the site itself (or is a blob: download), and the CSP is never
  // violated.
  const outside = requests.filter(({ url }) => !url.startsWith(`${baseURL}/`) && !url.startsWith("blob:") && !url.startsWith("data:"));
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

/** Clicks the button and returns the downloaded files by name. @param {import("@playwright/test").Page} page */
async function download(page, count = 1) {
  const downloads = [];
  const waiting = new Promise((resolve) => {
    page.on("download", async (item) => {
      downloads.push(item);
      if (downloads.length === count) resolve(undefined);
    });
  });
  await page.getByRole("button", { name: "정리된 파일 받기(ZIP)" }).click();
  await waiting;
  /** @type {Record<string, Uint8Array>} */
  const files = {};
  for (const item of downloads) {
    files[item.suggestedFilename()] = new Uint8Array(readFileSync(await item.path()));
  }
  return files;
}

/** @param {Uint8Array} bytes @param {"utf8" | "cp949"} [encoding] */
function inspect(bytes, encoding = "utf8") {
  const report = inspectZip(bytes, { encoding });
  expect(report.errors).toEqual([]);
  return report;
}

/** The table as [original, fixed, reasons] text rows. @param {import("@playwright/test").Page} page */
async function tableRows(page) {
  return page.locator("#result-rows tr").evaluateAll((rows) =>
    rows.map((row) => [...row.querySelectorAll("td")].map((cell) => cell.innerText?.replace(/\s+/g, " ").trim() ?? ""))
  );
}

test("the privacy notice is on the page @mobile", async ({ page }) => {
  await expect(page.getByText("파일은 서버로 전송되지 않습니다.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "파일 선택" })).toBeVisible();
});

test("one NFD file: the jamo are highlighted and the ZIP has the NFC name @mobile", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file(nfd("홍길동_레포트_진짜최종.hwp"), "보고서 내용")]);

  await expect(page.locator("#summary")).toHaveText(/파일 1개 · 이름 바뀜 1개/);
  await expect(page.locator("mark.jamo").first()).toHaveText("ㅎㅗㅇㄱㅣㄹㄷㅗㅇ");
  await expect(page.locator("#result-rows")).toContainText("자소 분리 10글자");
  // Pressing a reason explains it (there is no hover on a phone).
  await page.getByRole("button", { name: "자소 분리 10글자" }).click();
  await expect(page.locator(".chip-help")).toContainText("자음·모음으로 나눠 저장");

  const files = await download(page);
  expect(Object.keys(files)).toEqual(["fixed-files.zip"]);
  const report = inspect(files["fixed-files.zip"]);
  expect(report.entries.map((entry) => entry.name)).toEqual(["홍길동_레포트_진짜최종.hwp"]);
  expect(report.entries[0].flags & 0x800).toBe(0x800);
  expect(Buffer.from(report.entries[0].data).toString()).toBe("보고서 내용");
});

test("several files: forbidden characters, reserved names, collisions and macOS files", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([
    file(nfd("과제.docx"), "nfd"),
    file("과제.docx", "nfc"),
    file("보고서: 최종?.pdf"),
    file("CON.txt"),
    file(".DS_Store"),
    file("report.pdf")
  ]);

  await expect(page.locator("#summary")).toHaveText(/파일 5개 · 이름 바뀜 3개 · 제외 1개/);
  const rows = await tableRows(page);
  expect(rows.map((row) => row[2])).toEqual([
    "자소 분리 2글자 이름 충돌 → (2)",
    "변경 없음",
    "금지 문자 2개 → _",
    "예약 이름 → 앞에 _",
    "제외: macOS 전용 파일",
    "변경 없음"
  ]);

  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => [entry.name, Buffer.from(entry.data).toString()])).toEqual([
    ["과제 (2).docx", "nfd"],
    ["과제.docx", "nfc"],
    ["보고서_ 최종_.pdf", "보고서: 최종?.pdf"],
    ["_CON.txt", "CON.txt"],
    ["report.pdf", "report.pdf"]
  ]);
});

test("a dropped batch of files works like picked ones", async ({ page }) => {
  await page.evaluate((names) => {
    const transfer = new DataTransfer();
    for (const name of names) transfer.items.add(new File([name], name, { lastModified: Date.UTC(2024, 2, 15, 3, 4, 6) }));
    document.getElementById("drop-zone")?.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, [nfd("사진.jpg"), "plain.txt"]);

  await expect(page.locator("#summary")).toHaveText(/파일 2개 · 이름 바뀜 1개/);
  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => entry.name)).toEqual(["사진.jpg", "plain.txt"]);
  // 2024-03-15 12:04:06 in Seoul, kept from the file.
  expect(report.entries[0].dosTime).toEqual({ year: 2024, month: 3, day: 15, hour: 12, minute: 4, second: 6 });
  expect(report.entries[0].unixTime).toBe(Date.UTC(2024, 2, 15, 3, 4, 6) / 1000);
});

test("a picked folder keeps its structure, folder names fixed too", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Playwright can pick folders in Chromium only");
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-"));
  try {
    const top = join(root, nfd("과제"));
    mkdirSync(join(top, nfd("1주차")), { recursive: true });
    writeFileSync(join(top, nfd("1주차"), nfd("보고서.hwp")), "hwp");
    writeFileSync(join(top, "CON.txt"), "con");
    writeFileSync(join(top, ".DS_Store"), "junk");

    await page.locator("#folder-input").setInputFiles(top);
    await expect(page.locator("#summary")).toContainText("이름 바뀜");

    const report = inspect((await download(page))["fixed-files.zip"]);
    expect(report.entries.map((entry) => entry.name).sort()).toEqual(["과제/", "과제/1주차/", "과제/1주차/보고서.hwp", "과제/_CON.txt"].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Windows ZIP with CP949 names becomes a UTF-8 ZIP with the same data", async ({ page }) => {
  const cp949 = (text) => /** @type {Uint8Array} */ (encodeCp949(text));
  const windowsZip = buildRawZip([
    { name: cp949("과제\\보고서.hwp"), data: Buffer.from("hwp") },
    { name: cp949("캡처.png"), data: Buffer.from("png") }
  ]);
  await page.locator("#file-input").setInputFiles([{ name: "from-windows.zip", mimeType: "application/zip", buffer: Buffer.from(windowsZip) }]);

  await expect(page.locator("#result-rows")).toContainText("ZIP 이름 CP949 → UTF-8");
  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => [entry.name, Buffer.from(entry.data).toString()])).toEqual([
    ["과제/", ""],
    ["과제/보고서.hwp", "hwp"],
    ["캡처.png", "png"]
  ]);
});

test("a ZIP next to other files goes into a folder named after it", async ({ page }) => {
  const zip = buildRawZip([{ name: Buffer.from("inside.txt"), data: Buffer.from("x") }]);
  await page.locator("#file-input").setInputFiles([
    { name: nfd("묶음.zip"), mimeType: "application/zip", buffer: Buffer.from(zip) },
    file("other.txt")
  ]);
  await expect(page.locator("#summary")).toContainText("파일 2개");
  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => entry.name)).toEqual(["other.txt", "묶음/", "묶음/inside.txt"]);
});

test("a file that only looks like a ZIP goes in as a file, with a note", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("가짜.zip", "not a zip")]);
  await expect(page.locator("#messages")).toContainText("ZIP으로 읽을 수 없어 파일 그대로 넣었습니다");
  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => entry.name)).toEqual(["가짜.zip"]);
});

test("the CP949 option adds fixed-files-cp949.zip, and the table shows what CP949 cannot say", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file(nfd("한글 보고서.hwp")), file("사진😀.jpg")]);
  await page.getByLabel("구형 Windows용(CP949) ZIP도 함께 받기").check();
  await expect(page.locator("#result-rows")).toContainText("CP949 ZIP에서는 😀 → _");

  const files = await download(page, 2);
  expect(Object.keys(files).sort()).toEqual(["fixed-files-cp949.zip", "fixed-files.zip"]);
  expect(inspect(files["fixed-files.zip"]).entries.map((entry) => entry.name)).toEqual(["한글 보고서.hwp", "사진😀.jpg"]);

  const legacy = inspect(files["fixed-files-cp949.zip"], "cp949");
  expect(legacy.entries.map((entry) => entry.name)).toEqual(["한글 보고서.hwp", "사진_.jpg"]);
  expect(legacy.entries.every((entry) => (entry.flags & 0x800) === 0 && entry.versionMadeBy >> 8 === 0)).toBe(true);
});

test("files can be downloaded one by one, with a warning", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file(nfd("과제.hwp"), "hwp data")]);
  await page.getByRole("button", { name: "파일 그대로 받기 (메일 첨부에는 비추천)" }).click();
  await expect(page.locator("#raw-panel")).toBeVisible();

  const [item] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "과제.hwp 그대로 받기" }).click()]);
  expect(item.suggestedFilename().normalize("NFC")).toBe("과제.hwp");
  expect(readFileSync(await item.path(), "utf8")).toBe("hwp data");
});

test("a deflated entry of a dropped ZIP can be downloaded on its own", async ({ page, browserName }) => {
  const { deflateRawSync, crc32 } = await import("node:zlib");
  const text = "deflated ".repeat(100);
  const zip = buildRawZip([
    { name: Buffer.from("notes.txt"), method: 8, data: deflateRawSync(Buffer.from(text)), crc: crc32(Buffer.from(text)) >>> 0, uncompressedSize: text.length }
  ]);
  await page.locator("#file-input").setInputFiles([{ name: "a.zip", mimeType: "application/zip", buffer: Buffer.from(zip) }]);
  await page.getByRole("button", { name: "파일 그대로 받기 (메일 첨부에는 비추천)" }).click();
  const [item] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "notes.txt 그대로 받기" }).click()]);
  expect(readFileSync(await item.path(), "utf8")).toBe(text);
  expect(browserName).toBeTruthy();
});

test("clearing empties the table", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await expect(page.locator("#result")).toBeVisible();
  await page.getByRole("button", { name: "비우기" }).click();
  await expect(page.locator("#result")).toBeHidden();
});

test("a 150 MB file is zipped without freezing the page", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "one browser is enough for the size test");
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-big-"));
  try {
    const path = join(root, nfd("큰 파일.bin"));
    const chunk = Buffer.alloc(1024 * 1024);
    for (let index = 0; index < chunk.length; index += 1) chunk[index] = (index * 31) & 0xff;
    writeFileSync(path, Buffer.concat(Array.from({ length: 150 }, () => chunk)));
    await page.locator("#file-input").setInputFiles(path);
    await expect(page.locator("#summary")).toContainText("150.0 MB");

    // While the ZIP is being made, the page keeps answering.
    const downloading = download(page);
    const responsive = await page.evaluate(
      () =>
        new Promise((resolve) => {
          let longest = 0;
          let last = performance.now();
          const tick = () => {
            const now = performance.now();
            longest = Math.max(longest, now - last);
            last = now;
            if (document.getElementById("progress")?.hidden === false || longest > 1000) {
              setTimeout(() => resolve(longest), 300);
            } else {
              requestAnimationFrame(tick);
            }
          };
          requestAnimationFrame(tick);
        })
    );
    const files = await downloading;
    expect(responsive).toBeLessThan(500);
    const report = inspect(files["fixed-files.zip"]);
    expect(report.entries.map((entry) => [entry.name, entry.uncompressedSize])).toEqual([["큰 파일.bin", 150 * 1024 * 1024]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
