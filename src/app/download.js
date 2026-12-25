// Handing files to the browser's download, and taking single files back out of a dropped ZIP.
import { ZipReadFileError } from "../lib/zip-write.js";

/**
 * @param {Blob} blob @param {string} name
 */
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Long enough for the download to start, then the reference to the user's files is dropped.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * The data of one entry as a file of its own: a new file is itself; an entry of a dropped ZIP is sliced out, and
 * inflated when it was deflated. Only inflating reads the ZIP: when that fails, the ZIP was moved or changed after it
 * was added, or is damaged (ZipReadFileError). Any other error is a compression this browser cannot undo.
 * @param {import("../lib/zip-write.js").ZipEntry} entry
 * @returns {Promise<Blob>}
 */
export async function entryData(entry) {
  if (entry.blob) {
    return entry.blob;
  }
  const raw = entry.raw;
  if (!raw) {
    return new Blob([]);
  }
  const compressed = raw.archive.slice(raw.dataOffset, raw.dataOffset + raw.compressedSize);
  if (raw.method === 0) {
    return compressed;
  }
  if (raw.method === 8 && typeof DecompressionStream === "function") {
    const inflated = compressed.stream().pipeThrough(new DecompressionStream("deflate-raw"));
    try {
      return await new Response(inflated).blob();
    } catch (error) {
      throw new ZipReadFileError(entry.name, error);
    }
  }
  throw new Error("unsupported-method");
}
