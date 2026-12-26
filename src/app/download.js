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
 * inflated when it was deflated. When reading it fails, the file or the ZIP was moved or changed after it was added, or
 * the ZIP is damaged (ZipReadFileError). Any other error is a compression this browser cannot undo.
 * @param {import("../lib/zip-write.js").ZipEntry} entry
 * @returns {Promise<Blob>}
 */
export async function entryData(entry) {
  const raw = entry.raw;
  const data = raw ? raw.archive.slice(raw.dataOffset, raw.dataOffset + raw.compressedSize) : entry.blob ?? new Blob([]);
  // Made before the ZIP is read: a browser that does not know "deflate-raw" throws here, which is no fault of the ZIP.
  const inflate = raw?.method === 8 && typeof DecompressionStream === "function" ? new DecompressionStream("deflate-raw") : null;
  if (raw && raw.method !== 0 && !inflate) {
    throw new Error("unsupported-method");
  }
  try {
    if (inflate) {
      return await new Response(data.stream().pipeThrough(inflate)).blob();
    }
    // Only the browser's download reads the rest, and it does not tell the page when it fails: so one byte is tried here.
    await data.slice(0, 1).arrayBuffer();
    return data;
  } catch (error) {
    throw new ZipReadFileError(entry.name, error);
  }
}
