// Turns what the user dropped or picked into sources for plan.js: plain files and folders (with their paths), and
// ZIPs dropped on their own, whose entries are read instead of the ZIP file itself.
import { isMacMetadataName } from "../lib/plan.js";

/**
 * @typedef {import("../lib/plan.js").InputItem} InputItem
 * @typedef {(
 *   | { kind: "files", items: InputItem[] }
 *   | { kind: "zip", name: string, size: number, lastModified: number, items: InputItem[] }
 *   | { kind: "error", name: string, message: string }
 * )} Source
 */

const zipName = /\.zip$/i;

/**
 * Must be called during the drop event: DataTransfer items are gone once it returns.
 * @param {DataTransfer} dataTransfer
 * @returns {() => Promise<Source[]>}
 */
export function captureDrop(dataTransfer) {
  /** @type {FileSystemDirectoryEntry[]} */
  const folders = [];
  /** @type {File[]} */
  const files = [];
  for (const item of dataTransfer.items ?? []) {
    if (item.kind !== "file") {
      continue;
    }
    // The entry API is needed only to walk folders; a file is taken directly, which is also what works for files
    // handed over by scripts (WebKit's entry for those never answers).
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      folders.push(/** @type {FileSystemDirectoryEntry} */ (entry));
    } else {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (folders.length === 0 && files.length === 0) {
    // One at a time: a drop can hold more files than a single call takes as arguments.
    for (const file of dataTransfer.files ?? []) {
      files.push(file);
    }
  }

  return async () => {
    /** @type {InputItem[]} */
    const items = [];
    /** @type {string[]} */
    const skipped = [];
    for (const folder of folders) {
      await walkDirectory(folder, items, skipped);
    }
    const sources = await sourcesFrom(files, items);
    if (skipped.length > 0) {
      sources.push({ kind: "error", name: "읽지 못한 항목", message: `${firstNames(skipped)} (권한이 없거나 잠겨 있어 빼고 넣었습니다)` });
    }
    return sources;
  };
}

/**
 * Files from an <input type="file">. With `webkitdirectory`, each file's path is in webkitRelativePath.
 * @param {FileList | File[]} fileList
 */
export async function sourcesFromInput(fileList) {
  const files = [...fileList];
  const inFolders = files.filter((file) => file.webkitRelativePath);
  /** @type {InputItem[]} */
  const items = inFolders.map((file) => fileItem(file, file.webkitRelativePath.split("/").filter(Boolean)));
  return sourcesFrom(
    files.filter((file) => !file.webkitRelativePath),
    items
  );
}

/**
 * @param {File[]} topFiles files dropped or picked on their own (ZIPs among them are opened)
 * @param {InputItem[]} items files and folders found inside dropped folders
 * @returns {Promise<Source[]>}
 */
async function sourcesFrom(topFiles, items) {
  /** @type {Source[]} */
  const sources = [];
  // A file the browser lists but cannot read (no permission) would only fail the ZIP later; it is left out now.
  const unreadable = await unreadableFiles([...topFiles, ...items.flatMap((item) => (item.blob instanceof File ? [item.blob] : []))]);
  const plain = items.filter((item) => !(item.blob instanceof File && unreadable.has(item.blob)));
  topFiles = topFiles.filter((file) => !unreadable.has(file));
  if (unreadable.size > 0) {
    const names = [...unreadable].map((file) => file.webkitRelativePath || file.name);
    sources.push({ kind: "error", name: "읽지 못한 파일", message: `${firstNames(names)} (읽을 권한이 없어 빼고 넣었습니다)` });
  }

  for (const file of topFiles) {
    if (!zipName.test(file.name)) {
      plain.push(fileItem(file, [file.name]));
      continue;
    }
    let readZip;
    try {
      ({ readZip } = await import("../lib/zip-read.js"));
    } catch {
      // The reader itself did not load (the connection dropped, or the site was updated after the page was opened).
      // The ZIP is left out and the user is told: put in as a file, it would come back unrepaired inside the new ZIP.
      sources.push({ kind: "error", name: file.name, message: "ZIP을 여는 기능을 불러오지 못해 넣지 않았어요. 페이지를 새로 고친 뒤 다시 넣어 주세요." });
      continue;
    }
    try {
      const entries = await readZip(file);
      if (entries.every((entry) => entry.path.length === 0)) {
        // Nothing to list: without a note, the page would look as if it had not taken the ZIP.
        sources.push({ kind: "error", name: file.name, message: "비어 있는 ZIP이라 넣을 파일이 없어요." });
        continue;
      }
      sources.push({ kind: "zip", name: file.name, size: file.size, lastModified: file.lastModified, items: entries });
    } catch (error) {
      // Not a ZIP after all, or one that cannot be read: it goes in as a file, and the user is told.
      plain.push(fileItem(file, [file.name]));
      sources.push({ kind: "error", name: file.name, message: zipErrorMessage(error) });
    }
  }

  if (plain.length > 0) {
    sources.unshift({ kind: "files", items: plain });
  }
  return sources;
}

/**
 * The items of all sources together. A ZIP dropped alone is unpacked at the top; next to other things, each ZIP's
 * entries go into a folder named after it ("과제.zip" → "과제/…").
 * @param {Source[]} sources
 * @returns {InputItem[]}
 */
export function combineSources(sources) {
  // The same ZIP dropped twice is taken once.
  const zips = new Set();
  const content = sources.filter((source) => {
    if (source.kind === "error") return false;
    if (source.kind !== "zip") return true;
    const entries = source.items.map((item) => `${item.path.join("/")}:${item.raw?.crc32 ?? ""}`).join("|");
    const key = `${source.name}\u0000${source.size}\u0000${source.lastModified}\u0000${entries}`;
    if (zips.has(key)) return false;
    zips.add(key);
    return true;
  });
  /** @type {InputItem[]} */
  const items = [];
  const seen = new Set();

  for (const source of content) {
    if (source.kind === "zip") {
      const folder = content.length === 1 ? [] : [source.name.replace(zipName, "") || source.name];
      // One at a time: a ZIP can hold more entries than a single call takes as arguments.
      for (const item of source.items) {
        // A file entry called "." or ".." has no name of its own (see decodeEntryPath): it would get the folder's.
        if (item.path.length === 0 && !item.isDirectory) {
          continue;
        }
        items.push({ ...item, path: [...folder, ...item.path], pathInfo: item.pathInfo && [...folder.map(() => null), ...item.pathInfo] });
      }
      continue;
    }
    for (const item of source.items) {
      // The same file dropped twice is taken once.
      const key = `${item.path.join("/")}\u0000${item.isDirectory ? "d" : item.size}\u0000${item.lastModified}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }
  }
  return items;
}

/**
 * The files whose first byte cannot be read, tried a few at a time.
 * @param {File[]} files
 * @returns {Promise<Set<File>>}
 */
async function unreadableFiles(files) {
  const unreadable = new Set();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next];
      next += 1;
      if (file.size === 0) continue;
      try {
        await file.slice(0, 1).arrayBuffer();
      } catch {
        unreadable.add(file);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, files.length) }, worker));
  return unreadable;
}

/** @param {File} file @param {string[]} path @returns {InputItem} */
function fileItem(file, path) {
  return { path, blob: file, size: file.size, lastModified: file.lastModified };
}

/**
 * Adds a dropped folder and everything in it. An entry that cannot be read (no permission, locked by the system) is
 * skipped and named in `skipped`; the rest still goes in. macOS metadata folders are listed but not read: they are
 * left out anyway, and on USB drives they are often unreadable.
 * @param {FileSystemDirectoryEntry} directory @param {InputItem[]} items @param {string[]} skipped
 */
async function walkDirectory(directory, items, skipped) {
  const path = directory.fullPath.split("/").filter(Boolean);
  items.push({ path, isDirectory: true });
  if (isMacMetadataName(directory.name)) {
    return;
  }

  const reader = directory.createReader();
  for (;;) {
    // readEntries gives at most 100 entries per call in Chrome; an empty batch means the end.
    let batch;
    try {
      batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    } catch {
      skipped.push(`${path.join("/")}/`);
      return;
    }
    if (batch.length === 0) {
      return;
    }
    for (const entry of batch) {
      if (entry.isDirectory) {
        await walkDirectory(/** @type {FileSystemDirectoryEntry} */ (entry), items, skipped);
        continue;
      }
      const entryPath = entry.fullPath.split("/").filter(Boolean);
      try {
        items.push(fileItem(await fileOf(/** @type {FileSystemFileEntry} */ (entry)), entryPath));
      } catch {
        skipped.push(entryPath.join("/"));
      }
    }
  }
}

/** @param {FileSystemFileEntry} entry @returns {Promise<File>} */
function fileOf(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/** "가, 나, 다, 라, 마 외 3개": the first five names, and how many more there are. @param {string[]} names */
function firstNames(names) {
  const more = names.length > 5 ? ` 외 ${names.length - 5}개` : "";
  return names.slice(0, 5).join(", ") + more;
}

/** @param {unknown} error */
function zipErrorMessage(error) {
  const code = /** @type {{ code?: string }} */ (error)?.code;
  if (code === "multi-disk") {
    return "여러 조각으로 나뉜 ZIP은 열 수 없어 파일 그대로 넣었습니다.";
  }
  if (code === "corrupt") {
    return "손상된 ZIP이라 안을 읽지 못해 파일 그대로 넣었습니다.";
  }
  return "ZIP으로 읽을 수 없어 파일 그대로 넣었습니다.";
}
