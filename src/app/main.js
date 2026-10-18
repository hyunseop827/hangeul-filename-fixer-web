// The tool page: drop or pick files, see the result table, download the fixed ZIP.
import { makePlan } from "../lib/plan.js";
import { createZip } from "../lib/zip-write.js";
import { captureDrop, combineSources, sourcesFromInput } from "./collect.js";
import { entryData, saveBlob } from "./download.js";
import { formatSize } from "./labels.js";
import { element, renderRows, summarize } from "./render.js";

/** Gmail turns bigger attachments into Drive links. */
const gmailLimit = 25 * 1024 * 1024;

const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const ui = {
  dropZone: byId("drop-zone"),
  fileInput: /** @type {HTMLInputElement} */ (byId("file-input")),
  folderInput: /** @type {HTMLInputElement} */ (byId("folder-input")),
  pickFiles: byId("pick-files"),
  pickFolder: byId("pick-folder"),
  result: byId("result"),
  summary: byId("summary"),
  messages: byId("messages"),
  download: /** @type {HTMLButtonElement} */ (byId("download-zip")),
  cp949: /** @type {HTMLInputElement} */ (byId("cp949-option")),
  progress: byId("progress"),
  progressBar: /** @type {HTMLProgressElement} */ (byId("progress-bar")),
  progressText: byId("progress-text"),
  rawMode: /** @type {HTMLButtonElement} */ (byId("raw-mode")),
  rawPanel: byId("raw-panel"),
  clear: byId("clear"),
  rows: /** @type {HTMLTableSectionElement} */ (byId("result-rows"))
};

const state = {
  /** @type {import("./collect.js").Source[]} */
  sources: [],
  cp949: false,
  rawMode: false,
  /** @type {import("../lib/plan.js").Plan | null} */
  plan: null,
  building: false,
  /** @type {Map<string, Blob>} */
  archives: new Map(),
  /** @type {Promise<typeof import("../lib/cp949.js")> | null} */
  cp949Module: null
};

// Dropping a file anywhere else on the page must not make the browser open it.
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (event) => event.preventDefault());
}

let dragDepth = 0;
ui.dropZone.addEventListener("dragenter", () => {
  dragDepth += 1;
  ui.dropZone.classList.add("is-dragging");
});
ui.dropZone.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) ui.dropZone.classList.remove("is-dragging");
});
ui.dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  ui.dropZone.classList.remove("is-dragging");
  if (event.dataTransfer) {
    addSources(captureDrop(event.dataTransfer));
  }
});

ui.pickFiles.addEventListener("click", () => ui.fileInput.click());
ui.pickFolder.addEventListener("click", () => ui.folderInput.click());
for (const input of [ui.fileInput, ui.folderInput]) {
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])];
    input.value = "";
    if (files.length > 0) {
      addSources(() => sourcesFromInput(files));
    }
  });
}
// Phones and tablets cannot pick folders (and some browsers lack the attribute).
if (!("webkitdirectory" in ui.folderInput) || matchMedia("(pointer: coarse)").matches) {
  ui.pickFolder.hidden = true;
}

ui.cp949.addEventListener("change", () => {
  state.cp949 = ui.cp949.checked;
  void refresh();
});
ui.download.addEventListener("click", () => void downloadArchives());
ui.rawMode.addEventListener("click", () => {
  state.rawMode = !state.rawMode;
  ui.rawMode.setAttribute("aria-expanded", String(state.rawMode));
  ui.rawPanel.hidden = !state.rawMode;
  render();
});
ui.clear.addEventListener("click", () => {
  state.sources = [];
  state.rawMode = false;
  ui.rawPanel.hidden = true;
  ui.rawMode.setAttribute("aria-expanded", "false");
  showMessages([]);
  void refresh();
});

/** @param {() => Promise<import("./collect.js").Source[]>} read */
async function addSources(read) {
  ui.summary.textContent = "파일을 읽는 중…";
  ui.result.hidden = false;
  try {
    const sources = await read();
    state.sources.push(...sources);
    showMessages(sources.filter((source) => source.kind === "error").map((source) => `${source.name}: ${source.message}`));
  } catch {
    showMessages(["파일을 읽지 못했어요. 다시 넣어 주세요."]);
  }
  await refresh();
}

async function refresh() {
  const items = combineSources(state.sources);
  let replaceNonCp949;
  if (state.cp949) {
    state.cp949Module ??= import("../lib/cp949.js");
    replaceNonCp949 = (await state.cp949Module).replaceNonCp949;
  }
  state.plan = makePlan(items, { cp949: state.cp949, replaceNonCp949 });
  state.archives.clear();
  render();
}

function render() {
  const plan = state.plan;
  if (!plan || plan.rows.length === 0) {
    ui.result.hidden = true;
    ui.rows.replaceChildren();
    return;
  }
  ui.result.hidden = false;

  const summary = summarize(plan);
  const parts = [`파일 ${summary.files}개`];
  if (summary.folders > 0) parts.push(`폴더 ${summary.folders}개`);
  parts.push(`이름 바뀜 ${summary.changed}개`);
  if (summary.warned > 0) parts.push(`경고 ${summary.warned}개`);
  if (summary.excluded > 0) parts.push(`제외 ${summary.excluded}개`);
  parts.push(formatSize(summary.bytes));
  ui.summary.textContent = parts.join(" · ");
  ui.download.disabled = plan.entries.length === 0;

  renderRows(ui.rows, plan, { cp949: state.cp949, rawMode: state.rawMode, onRawDownload: (row) => void downloadOne(row) });
}

async function downloadArchives() {
  const plan = state.plan;
  if (state.building || !plan) {
    return;
  }
  state.building = true;
  ui.download.disabled = true;
  ui.download.setAttribute("aria-busy", "true");
  const notes = [];
  try {
    const archive = await buildArchive(plan, "utf8");
    saveBlob(archive, "fixed-files.zip");
    notes.push(`fixed-files.zip을 받았어요 (${formatSize(archive.size)}).`);
    if (archive.size > gmailLimit) {
      notes.push("25MB가 넘어서 Gmail에 첨부하면 Google Drive 링크로 바뀝니다.");
    }
    if (state.cp949 && plan.cp949Entries) {
      const legacy = await buildArchive(plan, "cp949");
      saveBlob(legacy, "fixed-files-cp949.zip");
      notes.push(`구형 Windows용 fixed-files-cp949.zip도 받았어요 (${formatSize(legacy.size)}).`);
    }
    showMessages(notes, state.cp949 ? legacyRetryButton() : null);
  } catch (error) {
    showMessages([buildErrorMessage(error)]);
  } finally {
    state.building = false;
    ui.download.disabled = false;
    ui.download.removeAttribute("aria-busy");
    ui.progress.hidden = true;
  }
}

/** @param {import("../lib/plan.js").Plan} plan @param {"utf8" | "cp949"} encoding */
async function buildArchive(plan, encoding) {
  const cached = state.archives.get(encoding);
  if (cached) {
    return cached;
  }
  const entries = encoding === "cp949" ? plan.cp949Entries ?? [] : plan.entries;
  let frame = 0;
  const archive = await createZip(entries, {
    encoding,
    onProgress: ({ doneBytes, totalBytes }) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => showProgress(encoding, doneBytes, totalBytes));
    }
  });
  cancelAnimationFrame(frame);
  if (state.plan === plan) {
    state.archives.set(encoding, archive);
  }
  return archive;
}

/** @param {"utf8" | "cp949"} encoding @param {number} done @param {number} total */
function showProgress(encoding, done, total) {
  ui.progress.hidden = false;
  ui.progressBar.max = Math.max(total, 1);
  ui.progressBar.value = done;
  const percent = total > 0 ? Math.floor((done / total) * 100) : 100;
  ui.progressText.textContent = `${encoding === "cp949" ? "구형 Windows용 ZIP" : "ZIP"} 만드는 중… ${percent}%`;
}

/** Some browsers ask before a page starts a second download; this lets the user get it by hand. */
function legacyRetryButton() {
  const button = element("button", { type: "button", class: "link" }, ["구형 Windows용 ZIP이 안 받아졌다면 다시 받기"]);
  button.addEventListener("click", () => {
    const legacy = state.archives.get("cp949");
    if (legacy) saveBlob(legacy, "fixed-files-cp949.zip");
  });
  return button;
}

/** @param {import("../lib/plan.js").PlanRow} row */
async function downloadOne(row) {
  if (!row.entry || row.fixedName === null) {
    return;
  }
  try {
    saveBlob(await entryData(row.entry), row.fixedName);
  } catch {
    showMessages([`${row.fixedName}: 이 압축 방식은 브라우저에서 풀 수 없어요. ZIP으로 받아 주세요.`]);
  }
}

/** @param {unknown} error */
function buildErrorMessage(error) {
  const name = /** @type {{ name?: string }} */ (error)?.name;
  if (name === "NotReadableError" || name === "NotFoundError") {
    return "파일을 읽지 못했어요. 넣은 뒤에 원본이 바뀌었거나 옮겨졌을 수 있어요. 비우고 다시 넣어 주세요.";
  }
  if (name === "AbortError") {
    return "ZIP 만들기를 멈췄어요.";
  }
  return "ZIP을 만들지 못했어요. 파일이 너무 크거나 브라우저 메모리가 모자랄 수 있어요. 파일을 나눠서 시도해 주세요.";
}

/** @param {string[]} lines @param {HTMLElement | null} [extra] */
function showMessages(lines, extra = null) {
  ui.messages.replaceChildren(...lines.map((line) => element("p", {}, [line])), ...(extra ? [extra] : []));
  ui.messages.hidden = lines.length === 0 && !extra;
}
