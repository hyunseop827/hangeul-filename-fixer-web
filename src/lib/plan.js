// Turns dropped files, folders and ZIP entries into the rows of the result table and the entries of the new ZIP.
//
// Every file and folder name gets the rules of naming.js. Names are then made unique per folder the way Windows
// compares them (letter case ignored): a name that was already fine keeps it, otherwise the first one in order does,
// and the next ones become "이름 (2).ext", "이름 (3).ext", never taking a name another entry has of its own.
// Folders keep their structure. Paths that spell a folder in NFC and in NFD name one folder (no Mac can hold both,
// and browsers do not always spell a path the same way); two different folders that end up with the same name stay
// two folders ("자료", "자료 (2)").
import { fixFileName, splitFileName } from "./naming.js";

/**
 * Windows Explorer refuses to unpack a path over 260 characters (folders: 248), counting the folder it unpacks into.
 * That folder is often long: C:\Users\홍길동\Downloads\fixed-files\ is about 40 characters, Explorer's temporary
 * folder for a file opened inside the ZIP about 60, Outlook's attachment cache about 90. Paths inside the ZIP longer
 * than these get a warning.
 */
export const windowsPathWarningLength = 160;
export const windowsFolderPathWarningLength = 148;
/** NTFS allows 255 UTF-16 units per name. */
export const windowsNameLimit = 255;

/**
 * @typedef {object} InputItem
 * @property {string[]} path                 names from the top of the drop down to this item
 * @property {boolean} [isDirectory]
 * @property {number} [lastModified]         milliseconds since 1970
 * @property {number} [size]
 * @property {Blob} [blob]                   a new file's data
 * @property {import("./zip-write.js").RawZipData} [raw]   an entry of a dropped ZIP
 * @property {import("./zip-names.js").DecodedName} [decodedName]
 * @property {import("./zip-names.js").SegmentInfo[]} [pathInfo]   for ZIP entries: how each segment of `path` was read
 * @property {boolean} [isSymlink]
 * @property {"encrypted" | "corrupt" | null} [error]
 */

/**
 * @typedef {(
 *   | import("./naming.js").NameReason
 *   | { code: "collision", number: number }
 *   | { code: "encoding", from: import("./zip-names.js").NameEncoding }
 *   | { code: "repaired", how: import("./zip-names.js").Repair }
 *   | { code: "invalid-unicode" }
 * )} RowReason
 * @typedef {(
 *   | { code: "path-long", length: number }
 *   | { code: "name-long", length: number }
 *   | { code: "cp949-replaced", characters: string[] }
 *   | { code: "cp949-collision", number: number }
 * )} RowWarning
 * @typedef {(
 *   | { code: "mac-metadata", hidden: number }
 *   | { code: "too-long", hidden: number }
 *   | { code: "symlink" }
 *   | { code: "encrypted" }
 *   | { code: "corrupt" }
 * )} Exclusion
 */

/**
 * @typedef {object} PlanRow
 * @property {string} originalPath
 * @property {string} originalName
 * @property {boolean} isDirectory
 * @property {boolean} implicit           a folder only implied by the paths of its contents
 * @property {string | null} fixedPath    null when the row is excluded
 * @property {string | null} fixedName
 * @property {string | null} cp949Path    only with the CP949 option
 * @property {RowReason[]} reasons        why the row's own name changed; empty when it did not
 * @property {RowWarning[]} warnings
 * @property {Exclusion | null} excluded
 * @property {import("./zip-names.js").DecodedName | null} decodedName
 * @property {number | undefined} size
 * @property {number | undefined} lastModified
 * @property {number} depth
 * @property {import("./zip-write.js").ZipEntry | null} entry   what goes into the UTF-8 archive for this row
 */

/**
 * @typedef {object} Plan
 * @property {PlanRow[]} rows                                   folders before their contents
 * @property {import("./zip-write.js").ZipEntry[]} entries       for the UTF-8 archive
 * @property {import("./zip-write.js").ZipEntry[] | null} cp949Entries
 */

/**
 * @typedef {object} Node
 * @property {string} originalName
 * @property {boolean} isDirectory
 * @property {boolean} implicit
 * @property {InputItem | null} item
 * @property {InputItem | null} impliedBy  for an implicit folder, the first item inside it
 * @property {import("./zip-names.js").SegmentInfo | null} nameInfo  how this name was read from a ZIP
 * @property {Node[]} children
 * @property {Map<string, Node>} folders   child folders by their name in NFC, to merge repeated paths
 */

/** @typedef {{ originalPath: string, fixedPath: string, cp949Path: string, depth: number }} Location */

/**
 * @param {InputItem[]} items
 * @param {{ cp949?: boolean, replaceNonCp949?: (text: string) => { text: string, replaced: string[] }, now?: number }} [options]
 *   `replaceNonCp949` comes from cp949.js; the caller loads it only when the option is on.
 * @returns {Plan}
 */
export function makePlan(items, { cp949 = false, replaceNonCp949, now = Date.now() } = {}) {
  if (cp949 && !replaceNonCp949) {
    throw new Error("makePlan needs replaceNonCp949 for the CP949 option");
  }

  const root = makeNode("", true, true, null);
  for (const item of items) {
    if (item.path.length === 0) {
      continue;
    }
    let parent = root;
    item.path.slice(0, -1).forEach((segment, index) => {
      parent = folderNode(parent, segment, item, item.pathInfo?.[index] ?? null);
    });
    const name = /** @type {string} */ (item.path.at(-1));
    const nameInfo = item.pathInfo?.at(-1) ?? null;
    if (item.isDirectory) {
      const folder = folderNode(parent, name, item, nameInfo);
      // The folder's own entry decides how its name is shown, whatever paths named it first.
      folder.originalName = name;
      folder.implicit = false;
      folder.item = item;
    } else {
      const node = makeNode(name, false, false, item);
      node.nameInfo = nameInfo;
      parent.children.push(node);
    }
  }

  /** @type {Plan} */
  const plan = { rows: [], entries: [], cp949Entries: cp949 ? [] : null };
  visitFolder(root, { originalPath: "", fixedPath: "", cp949Path: "", depth: 0 }, plan, cp949 ? replaceNonCp949 : undefined, now);
  return plan;
}

/**
 * @param {Node} folder
 * @param {Location} at
 * @param {Plan} plan
 * @param {((text: string) => { text: string, replaced: string[] }) | undefined} replaceNonCp949
 * @param {number} now
 */
function visitFolder(folder, at, plan, replaceNonCp949, now) {
  const exclusions = exclusionsOf(folder);
  const kept = folder.children.filter((_child, index) => !exclusions[index]);

  // A name with half a surrogate pair (possible on NTFS) could not be written as UTF-8; it gets U+FFFD first.
  const fixed = kept.map((child) => fixFileName(toWellFormed(child.originalName)));
  const names = uniqueNames(
    kept.map((child, index) => ({ name: fixed[index].name, isDirectory: child.isDirectory, unchanged: fixed[index].name === child.originalName }))
  );
  const cp949Replaced = replaceNonCp949 ? names.map((name) => replaceNonCp949(name.name)) : null;
  const cp949Names = cp949Replaced
    ? uniqueNames(
        kept.map((child, index) => ({ name: cp949Replaced[index].text, isDirectory: child.isDirectory, unchanged: cp949Replaced[index].replaced.length === 0 }))
      )
    : null;

  let keptIndex = 0;
  folder.children.forEach((child, childIndex) => {
    const exclusion = exclusions[childIndex];
    if (exclusion) {
      plan.rows.push(excludedRow(child, exclusion, at));
      return;
    }

    const index = keptIndex;
    keptIndex += 1;
    const name = names[index];
    const originalPath = joinPath(at.originalPath, child.originalName);
    const fixedPath = joinPath(at.fixedPath, name.name);
    const cp949Name = cp949Names?.[index];
    const cp949Path = cp949Name ? joinPath(at.cp949Path, cp949Name.name) : null;
    const suffix = child.isDirectory ? "/" : "";
    // A ZIP header holds at most 65,535 bytes of name; no file system makes such a path, a crafted ZIP can. (After
    // its replacements every character of the CP949 path has a code: one byte for ASCII, two otherwise.)
    const cp949Bytes = cp949Path === null ? 0 : [...cp949Path + suffix].reduce((sum, character) => sum + (character.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    if (new TextEncoder().encode(fixedPath + suffix).length > 0xffff || cp949Bytes > 0xffff) {
      plan.rows.push(excludedRow(child, { code: "too-long", hidden: countDescendants(child) }, at));
      return;
    }
    const decodedName = (child.item ?? child.impliedBy)?.decodedName ?? null;

    /** @type {RowReason[]} */
    const reasons = [...fixed[index].reasons];
    if (toWellFormed(child.originalName) !== child.originalName) {
      reasons.push({ code: "invalid-unicode" });
    }
    // A name from a ZIP that was CP949, or UTF-8 without the flag, is written as flagged UTF-8 even when it reads the
    // same: the bytes, and what an old Windows shows, change.
    if (child.nameInfo?.repaired) {
      reasons.push({ code: "repaired", how: child.nameInfo.repaired });
    }
    if (child.nameInfo && changesEncoding(child.nameInfo)) {
      reasons.push({ code: "encoding", from: child.nameInfo.encoding });
    }
    if (name.number > 1) {
      reasons.push({ code: "collision", number: name.number });
    }

    /** @type {RowWarning[]} */
    const warnings = [];
    if (name.name.length > windowsNameLimit) {
      warnings.push({ code: "name-long", length: name.name.length });
    }
    if (fixedPath.length > (child.isDirectory ? windowsFolderPathWarningLength : windowsPathWarningLength)) {
      warnings.push({ code: "path-long", length: fixedPath.length });
    }
    const replaced = cp949Replaced?.[index].replaced ?? [];
    if (replaced.length > 0) {
      warnings.push({ code: "cp949-replaced", characters: replaced });
    }
    if (cp949Name && cp949Name.number > 1) {
      warnings.push({ code: "cp949-collision", number: cp949Name.number });
    }

    const lastModified = child.item?.lastModified ?? (child.isDirectory ? latestTime(child) : undefined) ?? now;
    plan.rows.push({
      originalPath,
      originalName: child.originalName,
      isDirectory: child.isDirectory,
      implicit: child.implicit,
      fixedPath,
      fixedName: name.name,
      cp949Path,
      reasons,
      warnings,
      excluded: null,
      decodedName,
      size: child.isDirectory ? undefined : child.item?.size ?? child.item?.blob?.size,
      lastModified,
      depth: at.depth,
      entry: null
    });

    /** @type {import("./zip-write.js").ZipEntry} */
    const entry = { name: fixedPath + suffix, lastModified };
    if (child.item?.raw) {
      entry.raw = child.item.raw;
    } else if (!child.isDirectory) {
      entry.blob = child.item?.blob;
    }
    /** @type {PlanRow} */ (plan.rows.at(-1)).entry = entry;
    plan.entries.push(entry);
    if (plan.cp949Entries && cp949Path !== null) {
      plan.cp949Entries.push({ ...entry, name: cp949Path + suffix });
    }

    if (child.isDirectory) {
      visitFolder(child, { originalPath, fixedPath, cp949Path: cp949Path ?? "", depth: at.depth + 1 }, plan, replaceNonCp949, now);
    }
  });
}

/**
 * Makes names unique within one folder. Case is ignored, as Windows (and macOS) ignore it. Names that are already
 * fine are given out first, then the others in order, then numbers; a number never takes a name some entry has of
 * its own.
 * @param {Array<{ name: string, isDirectory: boolean, unchanged: boolean }>} candidates
 * @returns {Array<{ name: string, number: number }>}
 */
export function uniqueNames(candidates) {
  const claimed = new Set();
  /** @type {Array<{ name: string, number: number } | null>} */
  const result = candidates.map(() => null);

  for (const pass of [true, false]) {
    candidates.forEach((candidate, index) => {
      const key = comparisonKey(candidate.name);
      if (candidate.unchanged === pass && !claimed.has(key)) {
        claimed.add(key);
        result[index] = { name: candidate.name, number: 1 };
      }
    });
  }

  return result.map((kept, index) => {
    if (kept) {
      return kept;
    }
    const { name: wanted, isDirectory } = candidates[index];
    for (let number = 2; ; number += 1) {
      const name = numberedName(wanted, number, isDirectory);
      const key = comparisonKey(name);
      if (!claimed.has(key)) {
        claimed.add(key);
        return { name, number };
      }
    }
  });
}

/**
 * "보고서 (2).hwp" for files (before the last extension, as the macOS app numbers copies), "자료 (2)" for folders.
 * @param {string} name @param {number} number @param {boolean} isDirectory
 */
export function numberedName(name, number, isDirectory) {
  if (isDirectory) {
    return `${name} (${number})`;
  }
  const { stem, extension } = splitFileName(name);
  return `${stem} (${number})${extension}`;
}

/**
 * Two names that Windows would take for the same file get the same key. NTFS compares names through a table that
 * upper-cases one UTF-16 unit at a time, so each character is upper-cased when that gives a single character, and
 * otherwise lower-cased when that does ("ᾳ" and "ᾼ" upper-case to two letters but are one name to NTFS). "ß" stays
 * "ß": it is not "SS" for Windows.
 * @param {string} name
 */
export function comparisonKey(name) {
  let key = "";
  for (const character of name) {
    const upper = character.toUpperCase();
    if ([...upper].length === 1) {
      key += upper;
      continue;
    }
    const lower = character.toLowerCase();
    key += [...lower].length === 1 ? lower : character;
  }
  return key;
}

/**
 * macOS files that mean nothing on Windows: Finder's .DS_Store, folder icons ("Icon\r"), the __MACOSX folder of
 * Archive Utility, and what a Mac leaves on USB drives (Spotlight and fsevents data, and .Trashes, which holds
 * deleted files). "Thumbs.db" and "desktop.ini" belong to Windows and stay.
 */
const macMetadataNames = new Set([
  ".DS_Store",
  "Icon\r",
  ".localized",
  "__MACOSX",
  ".Spotlight-V100",
  ".fseventsd",
  ".Trashes",
  ".TemporaryItems",
  ".DocumentRevisions-V100",
  ".VolumeIcon.icns",
  ".apdisk",
  ".com.apple.timemachine.donotpresent"
]);

/** True for the names of macOS metadata files and folders (which are left out, and need not be read). @param {string} name */
export function isMacMetadataName(name) {
  return macMetadataNames.has(name);
}

/**
 * Why each child of a folder is left out, or null. An AppleDouble file "._x" (resource fork and extended attributes
 * of "x", made on drives that cannot store them) is left out only next to its "x"; a "._" name of its own stays.
 * @param {Node} folder
 * @returns {Array<Exclusion | null>}
 */
function exclusionsOf(folder) {
  const names = new Set(folder.children.map((child) => child.originalName.normalize("NFC")));
  return folder.children.map((node) => {
    if (node.item?.error && !node.isDirectory) {
      return /** @type {Exclusion} */ ({ code: node.item.error });
    }
    if (node.item?.isSymlink) {
      return /** @type {Exclusion} */ ({ code: "symlink" });
    }
    const name = node.originalName;
    const isAppleDouble = name.startsWith("._") && names.has(name.slice(2).normalize("NFC"));
    return macMetadataNames.has(name) || isAppleDouble
      ? /** @type {Exclusion} */ ({ code: "mac-metadata", hidden: countDescendants(node) })
      : null;
  });
}

/**
 * @param {Node} node @param {Exclusion} exclusion @param {Location} at
 * @returns {PlanRow}
 */
function excludedRow(node, exclusion, at) {
  return {
    originalPath: joinPath(at.originalPath, node.originalName),
    originalName: node.originalName,
    isDirectory: node.isDirectory,
    implicit: node.implicit,
    fixedPath: null,
    fixedName: null,
    cp949Path: null,
    reasons: [],
    warnings: [],
    excluded: exclusion,
    decodedName: (node.item ?? node.impliedBy)?.decodedName ?? null,
    size: node.isDirectory ? undefined : node.item?.size ?? node.item?.blob?.size,
    lastModified: node.item?.lastModified,
    depth: at.depth,
    entry: null
  };
}

/** @param {Node} node */
function countDescendants(node) {
  return node.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

/** The newest time among what goes into the archive. @param {Node} node @returns {number | undefined} */
function latestTime(node) {
  const exclusions = exclusionsOf(node);
  let latest;
  node.children.forEach((child, index) => {
    if (exclusions[index]) {
      return;
    }
    const time = child.item?.lastModified ?? (child.isDirectory ? latestTime(child) : undefined);
    if (time !== undefined && (latest === undefined || time > latest)) {
      latest = time;
    }
  });
  return latest;
}

/** String.prototype.toWellFormed, which older Safari lacks. @param {string} text */
function toWellFormed(text) {
  return text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
}

/** @param {string} name @param {boolean} isDirectory @param {boolean} implicit @param {InputItem | null} item @returns {Node} */
function makeNode(name, isDirectory, implicit, item) {
  return { originalName: name, isDirectory, implicit, item, impliedBy: null, nameInfo: null, children: [], folders: new Map() };
}

/**
 * The folder `name` in `parent` (in either normalization), made when it is first named. Several ZIP entries can name one folder, read in
 * different encodings; a reading that changes the name's bytes is kept over one that does not, whatever the order.
 * @param {Node} parent @param {string} name @param {InputItem} item the item whose path names this folder
 * @param {import("./zip-names.js").SegmentInfo | null} nameInfo how that item's path spelled the name
 */
function folderNode(parent, name, item, nameInfo) {
  const key = name.normalize("NFC");
  let folder = parent.folders.get(key);
  if (!folder) {
    folder = makeNode(name, true, true, null);
    folder.impliedBy = item;
    parent.folders.set(key, folder);
    parent.children.push(folder);
  } else if (folder.implicit && name === key) {
    // Without an entry of its own, the folder is shown in its NFC spelling when any path uses it, so the result does
    // not depend on the order of the entries.
    folder.originalName = name;
  }
  if (nameInfo && (!folder.nameInfo || (!changesName(folder.nameInfo) && changesName(nameInfo)))) {
    folder.nameInfo = nameInfo;
  }
  return folder;
}

/** @param {import("./zip-names.js").SegmentInfo} info */
function changesEncoding(info) {
  return info.encoding !== "utf8-flag" && info.encoding !== "ascii";
}

/** @param {import("./zip-names.js").SegmentInfo} info */
function changesName(info) {
  return info.repaired !== null || changesEncoding(info);
}

/** @param {string} directory @param {string} name */
function joinPath(directory, name) {
  return directory === "" ? name : `${directory}/${name}`;
}
