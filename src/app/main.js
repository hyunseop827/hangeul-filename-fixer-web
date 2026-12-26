// The tool page: drop or pick files, see the result table, download the fixed ZIP.
import { makePlan } from "../lib/plan.js";
import { ZipReadFileError, createZip } from "../lib/zip-write.js";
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
  rawMode: false,
  /** @type {import("../lib/plan.js").Plan | null} */
  plan: null,
  /** What `plan` was made from; the page goes back to it when a new list cannot be made. */
  planned: { sources: /** @type {import("./collect.js").Source[]} */ ([]), cp949: false },
  /** @type {AbortController | null} */
  build: null,
  /** Counts "비우기": reading that started before the last one is dropped. */
  epoch: 0,
  /** Counts refreshes: an older one that finishes late does not overwrite a newer plan. */
  refreshId: 0,
  /** @type {Promise<boolean> | null} the refresh in progress (see refresh); a download waits for it */
  refreshing: null,
  /** Counts messages shown, so a late "stopped" note does not hide a newer one. */
  messageCount: 0,
  /** @type {Promise<typeof import("../lib/cp949.js")> | null} */
  cp949Module: null
};

// Files can be dropped anywhere on the page (once the table is long, the drop zone may be out of view); the browser
// must never open them itself.
let dragDepth = 0;
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("dragenter", (event) => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  dragDepth += 1;
  ui.dropZone.classList.add("is-dragging");
});
window.addEventListener("dragleave", (event) => {
  // Leaving the window has no related target; counting alone can get stuck when rows are redrawn under the pointer.
  dragDepth = event.relatedTarget === null ? 0 : Math.max(0, dragDepth - 1);
  if (dragDepth === 0) ui.dropZone.classList.remove("is-dragging");
});
window.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  ui.dropZone.classList.remove("is-dragging");
  if (event.dataTransfer?.types.includes("Files")) {
    void addSources(captureDrop(event.dataTransfer));
  }
});

ui.pickFiles.addEventListener("click", () => ui.fileInput.click());
ui.pickFolder.addEventListener("click", () => ui.folderInput.click());
for (const input of [ui.fileInput, ui.folderInput]) {
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])];
    input.value = "";
    if (files.length > 0) {
      void addSources(() => sourcesFromInput(files));
    }
  });
}
// Phones and tablets cannot pick folders (and some browsers lack the attribute).
if (!("webkitdirectory" in ui.folderInput) || matchMedia("(pointer: coarse)").matches) {
  ui.pickFolder.hidden = true;
}

ui.cp949.addEventListener("change", () => void refresh());
ui.download.addEventListener("click", () => void downloadArchives());
// An Enter key that is held down would press the button again and again, one download after the other.
ui.download.addEventListener("keydown", (event) => {
  if (event.repeat && event.key === "Enter") event.preventDefault();
});
ui.rawMode.addEventListener("click", () => {
  state.rawMode = !state.rawMode;
  ui.rawMode.setAttribute("aria-expanded", String(state.rawMode));
  ui.rawPanel.hidden = !state.rawMode;
  render();
});
ui.clear.addEventListener("click", () => {
  state.epoch += 1;
  state.sources = [];
  state.rawMode = false;
  ui.rawPanel.hidden = true;
  ui.rawMode.setAttribute("aria-expanded", "false");
  showMessages([]);
  void refresh();
  // The button that had focus is now hidden; start again where files are picked.
  ui.pickFiles.focus();
});

/** @param {() => Promise<import("./collect.js").Source[]>} read */
async function addSources(read) {
  const epoch = state.epoch;
  showMessages(["파일을 읽는 중…"]);
  let sources;
  try {
    sources = await read();
  } catch {
    if (epoch === state.epoch) showMessages(["파일을 읽지 못했어요. 다시 넣어 주세요."]);
    return;
  }
  if (epoch !== state.epoch) {
    return;
  }
  // A new array: state.planned keeps the one before.
  state.sources = [...state.sources, ...sources];
  showMessages(fileNotes(sources));
  await refresh();
  if (epoch === state.epoch) {
    revealResult();
  }
}

/** What to say about files that were left out, or taken as they are. @param {import("./collect.js").Source[]} sources */
function fileNotes(sources) {
  return sources.filter((source) => source.kind === "error").map((source) => `${source.name}: ${source.message}`);
}

/**
 * Scrolls to the result after files were added, when it starts in the lower part of the window (below the tall
 * drop zone it is easy to miss), or to the messages above it when there are any. Focus stays where it is; the
 * summary and the messages are announced on their own.
 */
function revealResult() {
  const target = ui.messages.hidden ? ui.result : ui.messages;
  if (target.hidden || target.getBoundingClientRect().top < window.innerHeight * 0.6) {
    return;
  }
  target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
}

function scrollBehavior() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/**
 * Makes the list again from what was put in. When that fails, the page goes back to the list it showed, with its files
 * and its CP949 option, and says so: 받기 then gives what is on screen.
 * @returns {Promise<boolean>} false when the list could not be made, or only without the CP949 option asked for
 */
function refresh() {
  const refreshId = ++state.refreshId;
  // Whatever archive was being made is for the old list.
  state.build?.abort();
  const refreshing = (async () => {
    let replaceNonCp949;
    let asAsked = true;
    // Asked each time: after going back to this page, the browser ticks the box again without a "change" event.
    if (ui.cp949.checked) {
      try {
        state.cp949Module ??= import("../lib/cp949.js");
        replaceNonCp949 = (await state.cp949Module).replaceNonCp949;
      } catch {
        asAsked = false;
        state.cp949Module = null;
        ui.cp949.checked = false;
        // Files just added may have been left out: that has to stay on screen.
        const added = state.sources.filter((source) => !state.planned.sources.includes(source));
        showMessages([...fileNotes(added), "구형 Windows용 표를 불러오지 못했어요. 페이지를 새로 고친 뒤 다시 켜 주세요."]);
      }
    }
    if (refreshId !== state.refreshId) {
      return true;
    }
    const { plan, planned } = state;
    const cp949 = ui.cp949.checked;
    try {
      state.plan = makePlan(combineSources(state.sources), { cp949, replaceNonCp949 });
      render();
    } catch (error) {
      console.error(error);
      state.plan = plan;
      state.sources = planned.sources;
      ui.cp949.checked = planned.cp949;
      showMessages(["목록을 만들지 못해서 방금 파일을 넣거나 옵션을 바꾼 것을 취소했어요. 파일을 나눠서 넣어 보고, 그래도 안 되면 페이지를 새로 고쳐 주세요."]);
      render();
      return false;
    }
    state.planned = { sources: state.sources, cp949 };
    return asAsked;
  })();
  state.refreshing = refreshing;
  void refreshing.finally(() => {
    if (state.refreshing === refreshing) state.refreshing = null;
  });
  return refreshing;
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

  renderRows(ui.rows, plan, { rawMode: state.rawMode, onRawDownload: (row) => void downloadOne(row) });
}

async function downloadArchives() {
  if (state.build || ui.download.getAttribute("aria-busy") === "true") {
    return;
  }
  const epoch = state.epoch;
  const hadFocus = document.activeElement === ui.download;
  ui.download.disabled = true;
  ui.download.setAttribute("aria-busy", "true");
  const build = new AbortController();
  let messageCount = state.messageCount;
  const notes = [];
  try {
    // A list or option that just changed may still be loading (the CP949 table); the download is for the new one,
    // and nothing is downloaded if that one could not be made or the list was cleared meanwhile.
    let made = true;
    while (state.refreshing) {
      made = await state.refreshing;
    }
    const plan = state.plan;
    if (!made || epoch !== state.epoch || !plan || plan.entries.length === 0) {
      return;
    }
    state.build = build;
    messageCount = state.messageCount;
    const archive = await buildArchive(plan, "utf8", build.signal);
    // A list changed while the archive was being made gets no download of the old one.
    build.signal.throwIfAborted();
    saveBlob(archive, "fixed-files.zip");
    notes.push(`fixed-files.zip을 받았어요 (${formatSize(archive.size)}).`);
    if (archive.size > gmailLimit) {
      notes.push("25MB가 넘어서 Gmail에 첨부하면 Google Drive 링크로 바뀌어요.");
    }
    let legacy = null;
    if (plan.cp949Entries) {
      legacy = await buildArchive(plan, "cp949", build.signal);
      build.signal.throwIfAborted();
      saveBlob(legacy, "fixed-files-cp949.zip");
      notes.push(`구형 Windows용 fixed-files-cp949.zip도 받았어요 (${formatSize(legacy.size)}).`);
    }
    showMessages(notes, legacy ? legacyRetryButton(legacy) : null);
  } catch (error) {
    // Stopped because the list changed: say so only if nothing newer (a cleared list, a note about added files) is
    // on screen.
    const stopped = /** @type {{ name?: string }} */ (error)?.name === "AbortError";
    if (!stopped || (state.messageCount === messageCount && state.plan?.entries.length)) {
      showMessages([buildErrorMessage(error)]);
    }
  } finally {
    if (state.build === build) {
      state.build = null;
    }
    ui.download.disabled = !state.plan || state.plan.entries.length === 0;
    ui.download.removeAttribute("aria-busy");
    // A disabled button loses the focus; it gets it back unless the focus has gone somewhere else meanwhile.
    if (hadFocus && document.activeElement === document.body) ui.download.focus({ preventScroll: true });
    ui.progress.hidden = true;
  }
}

/**
 * Made anew at every click: the archive refers to the user's files, and one that has changed or gone since the last
 * click would break the download off without a word.
 * @param {import("../lib/plan.js").Plan} plan @param {"utf8" | "cp949"} encoding @param {AbortSignal} signal
 */
async function buildArchive(plan, encoding, signal) {
  const entries = encoding === "cp949" ? plan.cp949Entries ?? [] : plan.entries;
  let frame = 0;
  try {
    return await createZip(entries, {
      encoding,
      signal,
      onProgress: ({ doneBytes, totalBytes }) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => showProgress(encoding, doneBytes, totalBytes));
      }
    });
  } finally {
    // Also when the build stops: a frame still waiting would show the progress bar again.
    cancelAnimationFrame(frame);
  }
}

/** @param {"utf8" | "cp949"} encoding @param {number} done @param {number} total */
function showProgress(encoding, done, total) {
  ui.progress.hidden = false;
  ui.progressBar.max = Math.max(total, 1);
  ui.progressBar.value = done;
  const percent = total > 0 ? Math.floor((done / total) * 100) : 100;
  ui.progressText.textContent = `${encoding === "cp949" ? "구형 Windows용 ZIP" : "ZIP"} 만드는 중… ${percent}%`;
}

/** Some browsers ask before a page starts a second download; this lets the user get it by hand. @param {Blob} legacy */
function legacyRetryButton(legacy) {
  const button = element("button", { type: "button", class: "link" }, ["구형 Windows용 ZIP이 안 받아졌다면 다시 받기"]);
  button.addEventListener("click", () => saveBlob(legacy, "fixed-files-cp949.zip"));
  return button;
}

/** @param {import("../lib/plan.js").PlanRow} row */
async function downloadOne(row) {
  if (!row.entry || row.fixedName === null) {
    return;
  }
  try {
    saveBlob(await entryData(row.entry), row.fixedName);
  } catch (error) {
    if (!row.entry.raw) {
      showMessages([buildErrorMessage(error)]);
      return;
    }
    const reason =
      error instanceof ZipReadFileError
        ? "넣은 ZIP에서 꺼내지 못했어요. ZIP이 넣은 뒤에 바뀌었거나 옮겨졌거나, 손상됐을 수 있어요. 확인한 뒤 비우고 다시 넣어 주세요."
        : "이 압축 방식은 브라우저에서 풀 수 없어요. ZIP으로 받아 주세요.";
    showMessages([`${row.fixedName}: ${reason}`]);
  }
}

/** @param {unknown} error */
function buildErrorMessage(error) {
  if (error instanceof ZipReadFileError) {
    return `‘${error.entryName}’ 파일을 읽지 못했어요. 넣은 뒤에 바뀌었거나 옮겨졌거나, 읽을 권한이 없을 수 있어요. 확인한 뒤 비우고 다시 넣어 주세요.`;
  }
  const name = /** @type {{ name?: string }} */ (error)?.name;
  if (name === "AbortError") {
    return "목록이 바뀌어서 ZIP 만들기를 멈췄어요. 다시 눌러 주세요.";
  }
  return "ZIP을 만들지 못했어요. 파일이 너무 크거나 브라우저 메모리가 모자랄 수 있어요. 파일을 나눠서 시도해 주세요.";
}

/** @param {string[]} lines @param {HTMLElement | null} [extra] */
function showMessages(lines, extra = null) {
  state.messageCount += 1;
  ui.messages.replaceChildren(...lines.map((line) => element("p", {}, [line])), ...(extra ? [extra] : []));
  ui.messages.hidden = lines.length === 0 && !extra;
  // Messages sit above the result; one that comes while the page is scrolled down to it (after a download) would
  // otherwise go unseen.
  if (!ui.messages.hidden && ui.messages.getBoundingClientRect().top < 0) {
    ui.messages.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
  }
}
