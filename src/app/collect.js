// Turns what the user dropped or picked into sources for plan.js: plain files and folders (with their paths), and
// ZIPs dropped on their own, whose entries are read instead of the ZIP file itself.

/**
 * @typedef {import("../lib/plan.js").InputItem} InputItem
 * @typedef {{ kind: "files", items: InputItem[] } | { kind: "zip", name: string, items: InputItem[] } | { kind: "error", name: string, message: string }} Source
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
    files.push(...(dataTransfer.files ?? []));
  }

  return async () => {
    /** @type {InputItem[]} */
    const items = [];
    for (const folder of folders) {
      await walkDirectory(folder, items);
    }
    return sourcesFrom(files, items);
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
  const plain = [...items];

  for (const file of topFiles) {
    if (!zipName.test(file.name)) {
      plain.push(fileItem(file, [file.name]));
      continue;
    }
    try {
      const { readZip } = await import("../lib/zip-read.js");
      sources.push({ kind: "zip", name: file.name, items: await readZip(file) });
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
  const content = sources.filter((source) => source.kind !== "error");
  /** @type {InputItem[]} */
  const items = [];
  const seen = new Set();

  for (const source of content) {
    if (source.kind === "zip") {
      const folder = content.length === 1 ? [] : [source.name.replace(zipName, "") || source.name];
      items.push(...source.items.map((item) => ({ ...item, path: [...folder, ...item.path], pathInfo: item.pathInfo && [...folder.map(() => null), ...item.pathInfo] })));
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

/** @param {File} file @param {string[]} path @returns {InputItem} */
function fileItem(file, path) {
  return { path, blob: file, size: file.size, lastModified: file.lastModified };
}

/** @param {FileSystemDirectoryEntry} directory @param {InputItem[]} items */
async function walkDirectory(directory, items) {
  const path = directory.fullPath.split("/").filter(Boolean);
  items.push({ path, isDirectory: true });

  const reader = directory.createReader();
  for (;;) {
    // readEntries gives at most 100 entries per call in Chrome; an empty batch means the end.
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) {
      return;
    }
    for (const entry of batch) {
      if (entry.isDirectory) {
        await walkDirectory(/** @type {FileSystemDirectoryEntry} */ (entry), items);
      } else {
        const file = await fileOf(/** @type {FileSystemFileEntry} */ (entry));
        items.push(fileItem(file, entry.fullPath.split("/").filter(Boolean)));
      }
    }
  }
}

/** @param {FileSystemFileEntry} entry @returns {Promise<File>} */
function fileOf(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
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
