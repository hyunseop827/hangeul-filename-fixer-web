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
const windowsNameLimit = 255;
/**
 * How many folders may be nested; the next one is left out with what is in it. The functions that walk the tree call
 * themselves for every level: one name in a crafted ZIP can hold 32,767 folders, and fewer than 1,500 can overflow
 * the call stack. Windows Explorer cannot open paths this deep: its 260 characters hold about 130 folders at most.
 */
export const maxFolderDepth = 256;

/**
 * @typedef {object} InputItem
 * @property {string[]} path                 names from the top of the drop down to this item
 * @property {boolean} [isDirectory]
 * @property {number} [lastModified]         milliseconds since 1970
 * @property {number} [size]
 * @property {Blob} [blob]                   a new file's data
 * @property {import("./zip-write.js").RawZipData} [raw]   an entry of a dropped ZIP
 * @property {(import("./zip-names.js").SegmentInfo | null)[]} [pathInfo]   for ZIP entries: how each segment of `path` was
 *   read; null for the folder named after the ZIP (see combineSources in collect.js)
 * @property {boolean} [isSymlink]
 * @property {"encrypted" | "corrupt" | null} [error]
 */

/**
 * @typedef {(
 *   | import("./naming.js").NameReason
 *   | { code: "collision", number: number }
 *   | { code: "encoding", from: import("./zip-names.js").NameEncoding }
 *   | { code: "repaired" }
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
 *   | { code: "too-deep" }
 *   | { code: "too-long" }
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
 * @property {string | null} fixedPath    null when the row is excluded
 * @property {string | null} fixedName
 * @property {string | null} cp949Path    only with the CP949 option
 * @property {RowReason[]} reasons        why the row's own name (or only its encoding) changed; empty when it did not
 * @property {RowWarning[]} warnings
 * @property {Exclusion | null} excluded
 * @property {number | undefined} size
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
 * @property {boolean} implicit          a folder only implied by the paths of its contents
 * @property {boolean} isTooDeep         a folder below maxFolderDepth: it stands for all that is in it
 * @property {InputItem | null} item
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
    const folders = item.isDirectory ? item.path : item.path.slice(0, -1);
    let folder = root;
    folders.slice(0, maxFolderDepth + 1).forEach((segment, index) => {
      folder = folderNode(folder, segment, item.pathInfo?.[index] ?? null);
    });
    const name = /** @type {string} */ (item.path.at(-1));
    if (folders.length > maxFolderDepth) {
      folder.isTooDeep = true;
    } else if (item.isDirectory) {
      // The folder's own entry decides how its name is shown, whatever paths named it first.
      folder.originalName = name;
      folder.implicit = false;
      folder.item = item;
    } else {
      const node = makeNode(name, false, false, item);
      node.nameInfo = item.pathInfo?.at(-1) ?? null;
      folder.children.push(node);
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
  const namings = nameChildren(folder.children.filter((_child, index) => !exclusions[index]), replaceNonCp949);

  folder.children.forEach((child, index) => {
    const exclusion = exclusions[index];
    if (exclusion) {
      plan.rows.push(excludedRow(child, exclusion, at));
      return;
    }

    const naming = /** @type {Naming} */ (namings.get(child));
    const fixedPath = joinPath(at.fixedPath, naming.name);
    const cp949Path = naming.cp949 ? joinPath(at.cp949Path, naming.cp949.name) : null;
    const suffix = child.isDirectory ? "/" : "";
    // A ZIP header holds at most 65,535 bytes of name; no file system makes such a path, a crafted ZIP can. (After
    // its replacements every character of the CP949 path has a code: one byte for ASCII, two otherwise.)
    const cp949Bytes = cp949Path === null ? 0 : [...cp949Path + suffix].reduce((sum, character) => sum + (character.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    if (new TextEncoder().encode(fixedPath + suffix).length > 0xffff || cp949Bytes > 0xffff) {
      plan.rows.push(excludedRow(child, { code: "too-long" }, at));
      return;
    }

    /** @type {import("./zip-write.js").ZipEntry} */
    const entry = { name: fixedPath + suffix, lastModified: timeOf(child) ?? now };
    if (child.item?.raw) {
      entry.raw = child.item.raw;
    } else if (!child.isDirectory) {
      entry.blob = child.item?.blob;
    }
    plan.entries.push(entry);
    if (plan.cp949Entries && cp949Path !== null) {
      plan.cp949Entries.push({ ...entry, name: cp949Path + suffix });
    }

    /** @type {PlanRow} */
    const row = {
      ...sourceOf(child, at),
      fixedPath,
      fixedName: naming.name,
      cp949Path,
      reasons: reasonsFor(child, naming),
      warnings: warningsFor(child, naming, fixedPath),
      excluded: null,
      entry
    };
    plan.rows.push(row);

    if (child.isDirectory) {
      visitFolder(child, { originalPath: row.originalPath, fixedPath, cp949Path: cp949Path ?? "", depth: at.depth + 1 }, plan, replaceNonCp949, now);
    }
  });
}

/**
 * @typedef {object} Naming  The names one item gets in its folder.
 * @property {string} name
 * @property {number} number     from 2 when the name got a number
 * @property {import("./naming.js").NameReason[]} reasons
 * @property {{ name: string, number: number, replaced: string[] } | null} cp949   only with the CP949 option
 */

/**
 * @param {Node[]} children the items of one folder that go into the archive
 * @param {((text: string) => { text: string, replaced: string[] }) | undefined} replaceNonCp949
 * @returns {Map<Node, Naming>}
 */
function nameChildren(children, replaceNonCp949) {
  // A name with half a surrogate pair (possible on NTFS) could not be written as UTF-8; it gets U+FFFD first.
  const fixed = children.map((child) => fixFileName(toWellFormed(child.originalName)));
  const names = uniqueNames(
    children.map((child, index) => ({ name: fixed[index].name, isDirectory: child.isDirectory, unchanged: fixed[index].name === child.originalName }))
  );
  const replacements = replaceNonCp949 ? names.map(({ name }) => replaceNonCp949(name)) : null;
  const cp949Names =
    replacements &&
    uniqueNames(
      children.map((child, index) => ({ name: replacements[index].text, isDirectory: child.isDirectory, unchanged: replacements[index].replaced.length === 0 }))
    );
  return new Map(
    children.map((child, index) => [
      child,
      {
        ...names[index],
        reasons: fixed[index].reasons,
        cp949: replacements && cp949Names && { ...cp949Names[index], replaced: replacements[index].replaced }
      }
    ])
  );
}

/** Why the item's own name changed. @param {Node} node @param {Naming} naming */
function reasonsFor(node, naming) {
  /** @type {RowReason[]} */
  const reasons = [...naming.reasons];
  if (toWellFormed(node.originalName) !== node.originalName) {
    reasons.push({ code: "invalid-unicode" });
  }
  if (node.nameInfo?.repaired) {
    reasons.push({ code: "repaired" });
  }
  // A name from a ZIP that was CP949, or UTF-8 without the flag, is written as flagged UTF-8 even when it reads the
  // same: the bytes, and what an old Windows shows, change.
  if (node.nameInfo && changesEncoding(node.nameInfo)) {
    reasons.push({ code: "encoding", from: node.nameInfo.encoding });
  }
  if (naming.number > 1) {
    reasons.push({ code: "collision", number: naming.number });
  }
  return reasons;
}

/** @param {Node} node @param {Naming} naming @param {string} fixedPath */
function warningsFor(node, { name, cp949 }, fixedPath) {
  /** @type {RowWarning[]} */
  const warnings = [];
  if (name.length > windowsNameLimit) {
    warnings.push({ code: "name-long", length: name.length });
  }
  if (fixedPath.length > (node.isDirectory ? windowsFolderPathWarningLength : windowsPathWarningLength)) {
    warnings.push({ code: "path-long", length: fixedPath.length });
  }
  if (cp949 && cp949.replaced.length > 0) {
    warnings.push({ code: "cp949-replaced", characters: cp949.replaced });
  }
  if (cp949 && cp949.number > 1) {
    warnings.push({ code: "cp949-collision", number: cp949.number });
  }
  return warnings;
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
    if (node.isTooDeep) {
      return /** @type {Exclusion} */ ({ code: "too-deep" });
    }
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
    ...sourceOf(node, at),
    fixedPath: null,
    fixedName: null,
    cp949Path: null,
    reasons: [],
    warnings: [],
    excluded: exclusion,
    entry: null
  };
}

/** The part of a row that says what was put in, whatever becomes of it. @param {Node} node @param {Location} at */
function sourceOf(node, at) {
  return {
    originalPath: joinPath(at.originalPath, node.originalName),
    originalName: node.originalName,
    isDirectory: node.isDirectory,
    size: node.isDirectory ? undefined : node.item?.size ?? node.item?.blob?.size,
    depth: at.depth
  };
}

/** @param {Node} node */
function countDescendants(node) {
  return node.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

/** The item's own time; for a folder without one, the newest inside it. @param {Node} node @returns {number | undefined} */
function timeOf(node) {
  return node.item?.lastModified ?? (node.isDirectory ? latestTime(node) : undefined);
}

/** The newest time among what goes into the archive. @param {Node} node @returns {number | undefined} */
function latestTime(node) {
  const exclusions = exclusionsOf(node);
  let latest;
  node.children.forEach((child, index) => {
    if (exclusions[index]) {
      return;
    }
    const time = timeOf(child);
    if (time !== undefined && (latest === undefined || time > latest)) {
      latest = time;
    }
  });
  return latest;
}

/** String.prototype.toWellFormed, which older Safari lacks. @param {string} text */
function toWellFormed(text) {
  // A pair is found first and stays, so what else matches is a half. (Safari before 16.4 loads no file with a lookbehind.)
  return text.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (match) => (match.length === 2 ? match : "\ufffd"));
}

/** @param {string} name @param {boolean} isDirectory @param {boolean} implicit @param {InputItem | null} item @returns {Node} */
function makeNode(name, isDirectory, implicit, item) {
  return { originalName: name, isDirectory, implicit, isTooDeep: false, item, nameInfo: null, children: [], folders: new Map() };
}

/**
 * The folder `name` in `parent` (in either normalization), made when it is first named. Several ZIP entries can name one folder, read in
 * different encodings; a reading that changes the name's bytes is kept over one that does not, whatever the order.
 * @param {Node} parent @param {string} name
 * @param {import("./zip-names.js").SegmentInfo | null} nameInfo how the item whose path names this folder spelled it
 */
function folderNode(parent, name, nameInfo) {
  const key = name.normalize("NFC");
  let folder = parent.folders.get(key);
  if (!folder) {
    folder = makeNode(name, true, true, null);
    parent.folders.set(key, folder);
    parent.children.push(folder);
  } else if (folder.implicit && name === key) {
    // Without an entry of its own, the folder is shown in its NFC spelling when any path uses it, so the result does
    // not depend on the order of the entries.
    folder.originalName = name;
  }
  if (nameInfo && (!folder.nameInfo || (!changesBytes(folder.nameInfo) && changesBytes(nameInfo)))) {
    folder.nameInfo = nameInfo;
  }
  return folder;
}

/** @param {import("./zip-names.js").SegmentInfo} info */
function changesEncoding(info) {
  return info.encoding !== "utf8-flag" && info.encoding !== "ascii";
}

/** @param {import("./zip-names.js").SegmentInfo} info */
function changesBytes(info) {
  return info.repaired !== null || changesEncoding(info);
}

/** @param {string} directory @param {string} name */
function joinPath(directory, name) {
  return directory === "" ? name : `${directory}/${name}`;
}
