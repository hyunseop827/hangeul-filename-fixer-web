// The tool page end to end: files in (picker, folder picker, drop, ZIP), table, ZIP out, and the downloaded ZIP
// checked byte by byte with scripts/zip-inspect.mjs.
import { expect, test } from "@playwright/test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test.beforeEach(async ({ page }) => {
  requests = [];
  errors = [];
  page.on("request", (request) => requests.push({ url: request.url() }));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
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
  await expect(page.locator(".hero .privacy")).toBeVisible();
  await expect(page.locator(".hero .privacy")).toContainText("파일은 서버로 보내지 않아요.");
  await expect(page.getByRole("button", { name: "파일 선택" })).toBeVisible();
});

test("after files are added the page scrolls to the result, with the download button in view @mobile", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("#download-zip")).toBeHidden();
  await page.locator("#file-input").setInputFiles([file(nfd("과제.hwp"))]);
  await expect(page.locator("#summary")).toContainText("파일 1개");
  await expect(page.locator("#download-zip")).toBeInViewport({ ratio: 1 });
  // Focus is not moved: the next Tab still starts from where it was.
  await expect(page.locator("#download-zip")).not.toBeFocused();
});

test("messages above the result stay in view: a note after adding, and the notes after a download @mobile", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator("#file-input").setInputFiles([file("가짜.zip", "not a zip"), file(nfd("과제.hwp"))]);
  await expect(page.locator("#messages")).toContainText("ZIP으로 읽을 수 없어 파일 그대로 넣었습니다");
  await expect(page.locator("#messages")).toBeInViewport({ ratio: 1 });
  // Scrolled down past the messages, a download's notes still come into view.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await download(page);
  await expect(page.locator("#messages")).toContainText("fixed-files.zip을 받았어요");
  await expect(page.locator("#messages")).toBeInViewport();
});

test("one NFD file: the jamo are highlighted and the ZIP has the NFC name @mobile", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file(nfd("홍길동_레포트_진짜최종.hwp"), "보고서 내용")]);

  await expect(page.locator("#summary")).toHaveText(/파일 1개 · 이름 바뀜 1개/);
  await expect(page.locator("#result-rows mark.jamo").first()).toHaveText("ㅎㅗㅇㄱㅣㄹㄷㅗㅇ");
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
    // The NFD spelling reached the page: the folder row says its syllables were separated.
    expect((await tableRows(page))[0][2]).toContain("자소 분리 2글자");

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

test("folders nested thousands deep in a ZIP are left out and shown as such; the rest is taken", async ({ page }) => {
  const zip = buildRawZip([
    { name: Buffer.from("과제.hwp"), flags: 0x800, data: Buffer.from("hwp") },
    { name: Buffer.from(`${"a/".repeat(32_767)}f`), data: Buffer.from("x") }
  ]);
  await page.locator("#file-input").setInputFiles([{ name: "깊은 폴더.zip", mimeType: "application/zip", buffer: Buffer.from(zip) }]);
  await expect(page.locator("#summary")).toContainText("파일 1개 · 폴더 256개");
  await expect(page.locator("#summary")).toContainText("제외 1개");
  expect((await tableRows(page)).at(-1)).toEqual(["a", "ZIP에 넣지 않음", "제외: 폴더가 너무 깊음"]);
  // The indentation does not push the row out of the table's box, which would hide it.
  expect(await page.locator(".table-wrap").evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  await page.getByRole("button", { name: "제외: 폴더가 너무 깊음" }).click();
  await expect(page.locator(".chip-help")).toContainText("256단계");

  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries).toHaveLength(257);
  expect(report.entries[0].name).toBe("과제.hwp");
});

test("a file that only looks like a ZIP goes in as a file, with a note", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("가짜.zip", "not a zip")]);
  await expect(page.locator("#messages")).toContainText("ZIP으로 읽을 수 없어 파일 그대로 넣었습니다");
  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => entry.name)).toEqual(["가짜.zip"]);
});

test("when the page cannot load its ZIP reader, the note says so and the ZIP is left out", async ({ page }) => {
  await page.route("**/zip-read.js", (route) => route.abort());
  const thrown = [];
  page.on("pageerror", (error) => thrown.push(error.message));
  const zip = buildRawZip([{ name: Buffer.from("inside.txt"), data: Buffer.from("x") }]);
  await page.locator("#file-input").setInputFiles([{ name: "과제.zip", mimeType: "application/zip", buffer: Buffer.from(zip) }, file("other.txt")]);

  await expect(page.locator("#messages")).toHaveText("과제.zip: ZIP을 여는 기능을 불러오지 못해 넣지 않았어요. 페이지를 새로 고친 뒤 다시 넣어 주세요.");
  // The ZIP is not in the list, so it cannot come back unrepaired inside the new ZIP.
  await expect(page.locator("#summary")).toContainText("파일 1개");
  const report = inspect((await download(page))["fixed-files.zip"]);
  expect(report.entries.map((entry) => entry.name)).toEqual(["other.txt"]);

  // The browser reports the request this test aborted on its console; nothing else went wrong on the page.
  expect(thrown).toEqual([]);
  errors = [];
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

test("a deflated entry of a dropped ZIP can be downloaded on its own", async ({ page }) => {
  const { deflateRawSync, crc32 } = await import("node:zlib");
  const text = "deflated ".repeat(100);
  const zip = buildRawZip([
    { name: Buffer.from("notes.txt"), method: 8, data: deflateRawSync(Buffer.from(text)), crc: crc32(Buffer.from(text)) >>> 0, uncompressedSize: text.length }
  ]);
  await page.locator("#file-input").setInputFiles([{ name: "a.zip", mimeType: "application/zip", buffer: Buffer.from(zip) }]);
  await page.getByRole("button", { name: "파일 그대로 받기 (메일 첨부에는 비추천)" }).click();
  const [item] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "notes.txt 그대로 받기" }).click()]);
  expect(readFileSync(await item.path(), "utf8")).toBe(text);
});

test("an entry that cannot be taken out of a dropped ZIP says why", async ({ page }) => {
  const { deflateRawSync, crc32 } = await import("node:zlib");
  const data = Buffer.from("deflated ".repeat(100));
  const deflated = deflateRawSync(data);
  const entry = (name, method, bytes) => ({ name: Buffer.from(name), method, data: bytes, crc: crc32(data) >>> 0, uncompressedSize: data.length });
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-entry-"));
  try {
    const zip = join(root, "a.zip");
    writeFileSync(zip, buildRawZip([entry("bzip2.txt", 12, deflated), entry("damaged.txt", 8, Buffer.alloc(deflated.length, 0xff)), entry("notes.txt", 8, deflated), entry("stored.txt", 0, data)]));
    await page.locator("#file-input").setInputFiles(zip);
    await page.getByRole("button", { name: "파일 그대로 받기 (메일 첨부에는 비추천)" }).click();
    const unreadable = "넣은 ZIP에서 꺼내지 못했어요. ZIP이 넣은 뒤에 바뀌었거나 옮겨졌거나, 손상됐을 수 있어요. 확인한 뒤 비우고 다시 넣어 주세요.";

    await page.getByRole("button", { name: "bzip2.txt 그대로 받기" }).click();
    await expect(page.locator("#messages")).toHaveText("bzip2.txt: 이 압축 방식은 브라우저에서 풀 수 없어요. ZIP으로 받아 주세요.");
    await page.getByRole("button", { name: "damaged.txt 그대로 받기" }).click();
    await expect(page.locator("#messages")).toHaveText(`damaged.txt: ${unreadable}`);
    rmSync(zip);
    for (const name of ["notes.txt", "stored.txt"]) {
      await page.getByRole("button", { name: `${name} 그대로 받기` }).click();
      await expect(page.locator("#messages")).toHaveText(`${name}: ${unreadable}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a new file that is gone when it is downloaded on its own is named in a message, and no download starts", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-gone-"));
  try {
    const path = join(root, "과제.hwp");
    writeFileSync(path, "data");
    await page.locator("#file-input").setInputFiles(path);
    await page.getByRole("button", { name: "파일 그대로 받기 (메일 첨부에는 비추천)" }).click();
    let downloads = 0;
    page.on("download", () => {
      downloads += 1;
    });
    rmSync(path);
    await page.getByRole("button", { name: "과제.hwp 그대로 받기" }).click();
    await expect(page.locator("#messages")).toHaveText("‘과제.hwp’ 파일을 읽지 못했어요. 넣은 뒤에 바뀌었거나 옮겨졌거나, 읽을 권한이 없을 수 있어요. 확인한 뒤 비우고 다시 넣어 주세요.");
    expect(downloads).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a ZIP moved away after it was added ends in a message, not in a download that breaks off", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-moved-"));
  const downloads = [];
  page.on("download", (item) => downloads.push(item));
  try {
    for (const size of [10, 100_000]) {
      const zip = join(root, "과제.zip");
      writeFileSync(zip, buildRawZip([{ name: Buffer.from("notes.txt"), data: Buffer.alloc(size, 65) }]));
      await page.locator("#file-input").setInputFiles(zip);
      await expect(page.locator("#summary")).toContainText("파일 1개");
      rmSync(zip);
      await page.getByRole("button", { name: "정리된 파일 받기(ZIP)" }).click();
      await expect(page.locator("#messages")).toHaveText(
        "‘과제.zip’ 파일을 읽지 못했어요. 넣은 뒤에 바뀌었거나 옮겨졌거나, 읽을 권한이 없을 수 있어요. 확인한 뒤 비우고 다시 넣어 주세요."
      );
      await page.getByRole("button", { name: "비우기" }).click();
    }
    expect(downloads).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second download reads the files again: one that is gone by then is named in a message", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-second-"));
  const downloads = [];
  page.on("download", (item) => downloads.push(item.suggestedFilename()));
  const download = page.getByRole("button", { name: "정리된 파일 받기(ZIP)" });
  try {
    const data = Buffer.alloc(100_000, 65);
    for (const [name, bytes] of [["과제.zip", buildRawZip([{ name: Buffer.from("notes.txt"), data }])], ["과제.hwp", data]]) {
      const path = join(root, name);
      writeFileSync(path, bytes);
      await page.locator("#file-input").setInputFiles(path);
      for (const _ of [1, 2]) {
        const [item] = await Promise.all([page.waitForEvent("download"), download.click()]);
        await item.path();
        await expect(download).toBeEnabled();
      }
      rmSync(path);
      await download.click();
      await expect(page.locator("#messages")).toHaveText(
        `‘${name}’ 파일을 읽지 못했어요. 넣은 뒤에 바뀌었거나 옮겨졌거나, 읽을 권한이 없을 수 있어요. 확인한 뒤 비우고 다시 넣어 주세요.`
      );
      await page.getByRole("button", { name: "비우기" }).click();
    }
    expect(downloads).toEqual(Array(4).fill("fixed-files.zip"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("clearing empties the table", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await expect(page.locator("#result")).toBeVisible();
  await page.getByRole("button", { name: "비우기" }).click();
  await expect(page.locator("#result")).toBeHidden();
});

/**
 * Real folders dropped on the page, through Chromium's DevTools protocol (a script cannot make a DataTransfer with
 * folders in it). @param {import("@playwright/test").Page} page @param {string[]} paths
 */
async function dropPaths(page, paths) {
  const client = await page.context().newCDPSession(page);
  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await page.locator("#drop-zone").boundingBox());
  const point = { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 40) };
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await client.send("Input.dispatchDragEvent", { type, ...point, data });
  }
}

test("a dropped folder is walked; an unreadable folder inside is skipped and named", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "folders can be dropped through Chromium's DevTools protocol only");
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-drop-"));
  const locked = join(root, nfd("과제"), "locked");
  try {
    const top = join(root, nfd("과제"));
    mkdirSync(join(top, nfd("1주차")), { recursive: true });
    mkdirSync(join(top, ".Spotlight-V100"));
    mkdirSync(locked);
    writeFileSync(join(top, nfd("1주차"), nfd("보고서.hwp")), "hwp");
    writeFileSync(join(top, "a:b.txt"), "colon");
    writeFileSync(join(top, ".Spotlight-V100", "store.db"), "x");
    writeFileSync(join(locked, "secret.txt"), "x");
    writeFileSync(join(top, "no-permission.txt"), "x");
    chmodSync(join(top, "no-permission.txt"), 0o000);
    chmodSync(locked, 0o000);
    chmodSync(join(top, ".Spotlight-V100"), 0o000);

    await dropPaths(page, [top]);
    await expect(page.locator("#summary")).toContainText("이름 바뀜");
    // The message names the folder as the disk spells it (NFD here).
    await expect.poll(async () => (await page.locator("#messages").textContent())?.normalize("NFC")).toContain("과제/locked/");
    // A file the browser lists but cannot read is left out at once, not when the ZIP is made.
    await expect(page.locator("#messages")).toContainText("no-permission.txt");

    const rows = await tableRows(page);
    expect(rows.find((row) => row[0].startsWith(".Spotlight-V100"))?.[2]).toBe("제외: macOS 전용 파일");
    const report = inspect((await download(page))["fixed-files.zip"]);
    expect(report.entries.map((entry) => entry.name).sort()).toEqual(["과제/", "과제/1주차/", "과제/1주차/보고서.hwp", "과제/a_b.txt", "과제/locked/"].sort());
  } finally {
    chmodSync(join(root, nfd("과제"), "no-permission.txt"), 0o644);
    chmodSync(locked, 0o755);
    chmodSync(join(root, nfd("과제"), ".Spotlight-V100"), 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

test("files dropped on the table, outside the drop zone, are added too", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("first.txt")]);
  await expect(page.locator("#summary")).toContainText("파일 1개");
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["x"], "second.txt"));
    document.querySelector(".table-wrap")?.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await expect(page.locator("#summary")).toContainText("파일 2개");
});

test("the same ZIP dropped twice is taken once", async ({ page }) => {
  // From disk, so both picks see the same modification time, as two drops of one file do.
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-zip-"));
  try {
    const zip = join(root, "same.zip");
    writeFileSync(zip, buildRawZip([{ name: Buffer.from("z.txt"), data: Buffer.from("z") }]));
    await page.locator("#file-input").setInputFiles(zip);
    await expect(page.locator("#summary")).toContainText("파일 1개");
    await page.locator("#file-input").setInputFiles(zip);
    await expect(page.locator("#summary")).toContainText("파일 1개");
    const report = inspect((await download(page))["fixed-files.zip"]);
    expect(report.entries.map((entry) => entry.name)).toEqual(["z.txt"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("after clearing, focus goes back to the file picker button", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await page.getByRole("button", { name: "비우기" }).click();
  await expect(page.getByRole("button", { name: "파일 선택" })).toBeFocused();
});

test("after going to another page and back, the CP949 box says what the next download gives", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await page.locator("#cp949-option").check();
  await page.goto("/why/");
  await page.goBack();
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  const ticked = await page.locator("#cp949-option").isChecked();
  await page.getByRole("button", { name: "정리된 파일 받기(ZIP)" }).click();
  await expect(page.locator("#messages")).toContainText("fixed-files.zip을 받았어요");
  await expect(page.getByText("fixed-files-cp949.zip도 받았어요")).toHaveCount(ticked ? 1 : 0);
});

test("a table that stops at 2,000 rows says how many of the rest the ZIP leaves out", async ({ page }) => {
  const names = [...Array.from({ length: 2001 }, (_, index) => `${10_000 + index}.txt`), "z/.DS_Store"];
  const zip = buildRawZip(names.map((name) => ({ name: Buffer.from(name) })));
  await page.locator("#file-input").setInputFiles([{ name: "a.zip", mimeType: "application/zip", buffer: Buffer.from(zip) }]);
  await expect(page.locator("#result-rows tr").last()).toHaveText("외 3개 항목은 표에 다 보이지 않지만 제외한 1개 말고는 ZIP에 모두 들어갑니다.");
});

test("after a download the button has the focus again, and an Enter key held down gives one download", async ({ page }) => {
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  const button = page.getByRole("button", { name: "정리된 파일 받기(ZIP)" });
  await button.focus();
  await page.keyboard.down("Enter");
  await expect(page.locator("#messages")).toContainText("fixed-files.zip을 받았어요");
  await expect(button).toBeFocused();
  // A second "down" of a key that is still down is a repeat.
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.waitForTimeout(300);
  expect(downloads).toBe(1);
});

/** A file of `megabytes` MB with an NFD name, in a new temporary folder. */
function bigFile(megabytes) {
  const root = mkdtempSync(join(tmpdir(), "hff-e2e-big-"));
  const path = join(root, nfd("큰 파일.bin"));
  const chunk = Buffer.alloc(1024 * 1024);
  for (let index = 0; index < chunk.length; index += 1) chunk[index] = (index * 31) & 0xff;
  writeFileSync(path, Buffer.concat(Array.from({ length: megabytes }, () => chunk)));
  return { root, path };
}

test("a 300 MB file is zipped while the page keeps painting, even on a slow CPU", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "CPU throttling needs Chromium's DevTools protocol");
  test.setTimeout(240_000);
  const { root, path } = bigFile(300);
  try {
    await page.locator("#file-input").setInputFiles(path);
    await expect(page.locator("#summary")).toContainText("300.0 MB");
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });

    // Frames are counted from the click until the button is no longer busy.
    await page.evaluate(() => {
      const button = /** @type {HTMLElement} */ (document.getElementById("download-zip"));
      const stats = { longest: 0, frames: 0, progressSeen: false, done: false };
      /** @type {any} */ (window).frameStats = stats;
      let last = 0;
      const tick = (now) => {
        if (last) stats.longest = Math.max(stats.longest, now - last);
        last = now;
        stats.frames += 1;
        stats.progressSeen ||= document.getElementById("progress")?.hidden === false;
        if (stats.frames > 2 && !button.hasAttribute("aria-busy")) {
          stats.done = true;
          return;
        }
        requestAnimationFrame(tick);
      };
      button.addEventListener("click", () => requestAnimationFrame(tick), { once: true });
    });
    const files = await download(page);
    await page.waitForFunction(() => /** @type {any} */ (window).frameStats.done);
    const stats = await page.evaluate(() => /** @type {any} */ (window).frameStats);
    await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    expect(stats.progressSeen).toBe(true);
    expect(stats.longest).toBeLessThan(250);
    const report = inspect(files["fixed-files.zip"]);
    expect(report.entries.map((entry) => [entry.name, entry.uncompressedSize])).toEqual([["큰 파일.bin", 300 * 1024 * 1024]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("clearing while the ZIP is being made stops it and downloads nothing", async ({ page }) => {
  const { root, path } = bigFile(20);
  try {
    await page.locator("#file-input").setInputFiles(path);
    await expect(page.locator("#summary")).toContainText("20.0 MB");
    let downloads = 0;
    page.on("download", () => {
      downloads += 1;
    });
    // Both clicks in one task: the archive has started, and 비우기 comes before it can finish.
    const busyAtClear = await page.evaluate(() => {
      document.getElementById("download-zip")?.click();
      const busy = document.getElementById("download-zip")?.getAttribute("aria-busy");
      document.getElementById("clear")?.click();
      return busy;
    });
    expect(busyAtClear).toBe("true");
    await expect(page.locator("#result")).toBeHidden();
    await page.waitForTimeout(2000);
    expect(downloads).toBe(0);
    await expect(page.locator("#messages")).toBeHidden();
    await expect(page.locator("#download-zip")).not.toHaveAttribute("aria-busy", "true");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("turning on CP949 while the ZIP is being made stops it; the next click gives both archives", async ({ page }) => {
  const { root, path } = bigFile(20);
  try {
    await page.locator("#file-input").setInputFiles(path);
    await expect(page.locator("#summary")).toContainText("20.0 MB");
    let downloads = 0;
    page.on("download", () => {
      downloads += 1;
    });
    await page.evaluate(() => {
      document.getElementById("download-zip")?.click();
      document.getElementById("cp949-option")?.click();
    });
    await expect(page.locator("#messages")).toContainText("목록이 바뀌어서 ZIP 만들기를 멈췄어요");
    expect(downloads).toBe(0);
    // No progress bar is left behind by the stopped build.
    await page.waitForTimeout(200);
    await expect(page.locator("#progress")).toBeHidden();

    // Pressed at once, while the CP949 table may still be loading: the archive must follow the new option.
    const files = await download(page, 2);
    expect(Object.keys(files).sort()).toEqual(["fixed-files-cp949.zip", "fixed-files.zip"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pressing 받기 while the CP949 table loads, then 비우기, downloads nothing", async ({ page }) => {
  await page.route("**/cp949.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.locator("#file-input").setInputFiles([file(nfd("과제.hwp"))]);
  await expect(page.locator("#summary")).toContainText("파일 1개");
  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.getByLabel("구형 Windows용(CP949) ZIP도 함께 받기").check();
  await page.getByRole("button", { name: "정리된 파일 받기(ZIP)" }).click();
  await page.getByRole("button", { name: "비우기" }).click();
  await page.waitForTimeout(2500);
  expect(downloads).toBe(0);
  await expect(page.locator("#result")).toBeHidden();
});

test("받기 pressed while the CP949 table loads gives nothing when the table cannot be loaded, and the note stays", async ({ page }) => {
  let failTable = () => {};
  const pressed = new Promise((resolve) => {
    failTable = () => resolve(undefined);
  });
  await page.route("**/cp949.js", async (route) => {
    await pressed;
    await route.abort();
  });
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await expect(page.locator("#summary")).toContainText("파일 1개");
  const downloads = [];
  page.on("download", (item) => downloads.push(item.suggestedFilename()));

  const option = page.getByLabel("구형 Windows용(CP949) ZIP도 함께 받기");
  const button = page.getByRole("button", { name: "정리된 파일 받기(ZIP)" });
  await option.check();
  await button.click();
  failTable();
  await expect(option).not.toBeChecked();
  await expect(button).toBeEnabled();
  await page.waitForTimeout(500);
  expect(downloads).toEqual([]);
  await expect(page.locator("#messages")).toHaveText("구형 Windows용 표를 불러오지 못했어요. 페이지를 새로 고친 뒤 다시 켜 주세요.");

  // Pressed again, now without the option, it gives the ordinary ZIP.
  await button.click();
  await expect.poll(() => downloads).toEqual(["fixed-files.zip"]);
  // The browser reports the request this test aborted on its console.
  errors = [];
});

test("a CP949 table that cannot be loaded does not hide the note that a ZIP was left out", async ({ page }) => {
  let failTable = () => {};
  const noted = new Promise((resolve) => {
    failTable = () => resolve(undefined);
  });
  await page.route("**/zip-read.js", (route) => route.abort());
  await page.route("**/cp949.js", async (route) => {
    await noted;
    await route.abort();
  });
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await page.locator("#cp949-option").check();
  await page.locator("#file-input").setInputFiles([file("과제.zip")]);
  const messages = page.locator("#messages");
  await expect(messages).toContainText("과제.zip: ZIP을 여는 기능을 불러오지 못해 넣지 않았어요.");
  failTable();
  await expect(messages).toContainText("구형 Windows용 표를 불러오지 못했어요.");
  await expect(messages).toContainText("과제.zip: ZIP을 여는 기능을 불러오지 못해 넣지 않았어요.");
  // The browser reports the requests this test aborted on its console.
  errors = [];
});

/**
 * Loads the page again with a planner that fails for a file called "boom.txt", and for one called "no-cp949.txt" with
 * the CP949 option; its list with an "undrawable.txt" cannot be drawn. (No real input is known that does this.)
 * @param {import("@playwright/test").Page} page
 */
async function loadWithFailingPlanner(page) {
  const planner = readFileSync(new URL("../src/lib/plan.js", import.meta.url), "utf8").replace("export function makePlan(", "function makeRealPlan(");
  const failing = `
export function makePlan(items, options) {
  const has = (name) => items.some((item) => item.path.at(-1) === name);
  if (has("boom.txt") || (options.cp949 && has("no-cp949.txt"))) throw new Error("no list");
  const plan = makeRealPlan(items, options);
  if (has("undrawable.txt")) plan.rows.at(-1).originalName = null;
  return plan;
}`;
  await page.route("**/plan.js", (route) => route.fulfill({ contentType: "text/javascript", body: planner + failing }));
  await page.goto("/");
}
const listFailed = "목록을 만들지 못해서 방금 파일을 넣거나 옵션을 바꾼 것을 취소했어요. 파일을 나눠서 넣어 보고, 그래도 안 되면 페이지를 새로 고쳐 주세요.";

test("files the list cannot be made with are left out with a message; the list before and later files work", async ({ page }) => {
  const thrown = [];
  page.on("pageerror", (error) => thrown.push(error.message));
  await loadWithFailingPlanner(page);

  // As the first thing put in.
  await page.locator("#file-input").setInputFiles([file("boom.txt")]);
  await expect(page.locator("#messages")).toHaveText(listFailed);
  await expect(page.locator("#result")).toBeHidden();
  await page.locator("#file-input").setInputFiles([file("a.txt")]);
  await expect(page.locator("#summary")).toContainText("파일 1개");
  await expect(page.locator("#messages")).toBeHidden();

  // Added to a list: it stays as it was, 받기 gives what it shows, and the next file is added.
  for (const name of ["boom.txt", "undrawable.txt"]) {
    await page.locator("#file-input").setInputFiles([file("b.txt"), file(name)]);
    await expect(page.locator("#messages")).toHaveText(listFailed);
    await expect(page.locator("#summary")).toContainText("파일 1개");
    expect((await tableRows(page)).map((row) => row[0])).toEqual(["a.txt"]);
  }
  expect(inspect((await download(page))["fixed-files.zip"]).entries.map((entry) => entry.name)).toEqual(["a.txt"]);
  await page.locator("#file-input").setInputFiles([file("c.txt")]);
  await expect(page.locator("#summary")).toContainText("파일 2개");
  expect((await tableRows(page)).map((row) => row[0])).toEqual(["a.txt", "c.txt"]);

  // The cause is on the console, once each time.
  expect(errors).toHaveLength(3);
  expect(errors[0]).toContain("no list");
  expect(thrown).toEqual([]);
  errors = [];
});

test("a CP949 option the list cannot be made with is switched off again; 받기 pressed meanwhile gives nothing", async ({ page }) => {
  const thrown = [];
  page.on("pageerror", (error) => thrown.push(error.message));
  await loadWithFailingPlanner(page);
  let loadTable = () => {};
  const pressed = new Promise((resolve) => {
    loadTable = () => resolve(undefined);
  });
  await page.route("**/cp949.js", async (route) => {
    await pressed;
    await route.continue();
  });
  await page.locator("#file-input").setInputFiles([file("no-cp949.txt")]);
  await expect(page.locator("#summary")).toContainText("파일 1개");
  const downloads = [];
  page.on("download", (item) => downloads.push(item.suggestedFilename()));

  const option = page.getByLabel("구형 Windows용(CP949) ZIP도 함께 받기");
  const button = page.getByRole("button", { name: "정리된 파일 받기(ZIP)" });
  await option.check();
  // Pressed while the CP949 table still loads: the archives asked for cannot be made.
  await button.click();
  loadTable();
  await expect(page.locator("#messages")).toHaveText(listFailed);
  await expect(option).not.toBeChecked();
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveAttribute("aria-busy", "true");
  await page.waitForTimeout(500);
  expect(downloads).toEqual([]);
  await expect(page.locator("#messages")).toHaveText(listFailed);

  // Without the option everything is as before.
  await button.click();
  await expect(page.locator("#messages")).toContainText("fixed-files.zip을 받았어요");
  await expect.poll(() => downloads).toEqual(["fixed-files.zip"]);

  expect(errors).toEqual([expect.stringContaining("no list")]);
  expect(thrown).toEqual([]);
  errors = [];
});
