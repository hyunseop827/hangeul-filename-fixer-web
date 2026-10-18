// Turns dropped files, folders and ZIP entries into the rows of the result table and the entries of the new ZIP.
//
// Every file and folder name gets the rules of naming.js. Names are then made unique per folder the way Windows
// compares them (letter case ignored): a name that was already fine keeps it, otherwise the first one in order does,
// and the next ones become "이름 (2).ext", "이름 (3).ext", never taking a name another entry has of its own.
// Folders keep their structure; two folders that end up with the same name stay two folders ("자료", "자료 (2)").
import { fixFileName, splitFileName } from "./naming.js";

/** Longer relative paths may not fit Windows' 260-character limit once the folder they are unpacked in is added. */
export const windowsPathWarningLength = 200;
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
 * @property {"encrypted" | "corrupt" | null} [error]
 */

/**
 * @typedef {import("./naming.js").NameReason | { code: "collision", number: number }} RowReason
 * @typedef {(
 *   | { code: "path-long", length: number }
 *   | { code: "name-long", length: number }
 *   | { code: "cp949-replaced", characters: string[] }
 *   | { code: "cp949-collision", number: number }
 * )} RowWarning
 * @typedef {{ code: "mac-metadata", hidden: number } | { code: "encrypted" } | { code: "corrupt" }} Exclusion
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
 * @property {Node[]} children
 * @property {Map<string, Node>} folders   child folders by original name, to merge repeated paths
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
    for (const segment of item.path.slice(0, -1)) {
      parent = folderNode(parent, segment);
    }
    const name = /** @type {string} */ (item.path.at(-1));
    if (item.isDirectory) {
      const folder = folderNode(parent, name);
      folder.implicit = false;
      folder.item = item;
    } else {
      parent.children.push(makeNode(name, false, false, item));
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
  const exclusions = folder.children.map(exclusionOf);
  const kept = folder.children.filter((_child, index) => !exclusions[index]);

  const fixed = kept.map((child) => fixFileName(child.originalName));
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

    /** @type {RowReason[]} */
    const reasons = [...fixed[index].reasons];
    if (name.number > 1) {
      reasons.push({ code: "collision", number: name.number });
    }

    /** @type {RowWarning[]} */
    const warnings = [];
    if (name.name.length > windowsNameLimit) {
      warnings.push({ code: "name-long", length: name.name.length });
    }
    if (fixedPath.length > windowsPathWarningLength) {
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
      decodedName: child.item?.decodedName ?? null,
      size: child.isDirectory ? undefined : child.item?.size ?? child.item?.blob?.size,
      lastModified,
      depth: at.depth
    });

    const suffix = child.isDirectory ? "/" : "";
    /** @type {import("./zip-write.js").ZipEntry} */
    const entry = { name: fixedPath + suffix, lastModified };
    if (child.item?.raw) {
      entry.raw = child.item.raw;
    } else if (!child.isDirectory) {
      entry.blob = child.item?.blob;
    }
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
 * Two names that Windows would take for the same file get the same key: each character is upper-cased when that
 * keeps it a single character (NTFS compares through such a table; "ß" does not become "SS").
 * @param {string} name
 */
export function comparisonKey(name) {
  let key = "";
  for (const character of name) {
    const upper = character.toUpperCase();
    key += [...upper].length === 1 ? upper : character;
  }
  return key;
}

/** macOS metadata that only clutters a Windows folder: .DS_Store, AppleDouble "._" files, __MACOSX, "Icon\r". */
function exclusionOf(/** @type {Node} */ node) {
  if (node.item?.error) {
    return /** @type {Exclusion} */ ({ code: node.item.error });
  }
  const name = node.originalName;
  const isMacMetadata = node.isDirectory
    ? name === "__MACOSX"
    : name === ".DS_Store" || name.startsWith("._") || name === "Icon\r";
  return isMacMetadata ? /** @type {Exclusion} */ ({ code: "mac-metadata", hidden: countDescendants(node) }) : null;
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
    decodedName: node.item?.decodedName ?? null,
    size: node.isDirectory ? undefined : node.item?.size ?? node.item?.blob?.size,
    lastModified: node.item?.lastModified,
    depth: at.depth
  };
}

/** @param {Node} node */
function countDescendants(node) {
  return node.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

/** @param {Node} node @returns {number | undefined} */
function latestTime(node) {
  let latest;
  for (const child of node.children) {
    const time = child.item?.lastModified ?? (child.isDirectory ? latestTime(child) : undefined);
    if (time !== undefined && (latest === undefined || time > latest)) {
      latest = time;
    }
  }
  return latest;
}

/** @param {string} name @param {boolean} isDirectory @param {boolean} implicit @param {InputItem | null} item @returns {Node} */
function makeNode(name, isDirectory, implicit, item) {
  return { originalName: name, isDirectory, implicit, item, children: [], folders: new Map() };
}

/** @param {Node} parent @param {string} name */
function folderNode(parent, name) {
  let folder = parent.folders.get(name);
  if (!folder) {
    folder = makeNode(name, true, true, null);
    parent.folders.set(name, folder);
    parent.children.push(folder);
  }
  return folder;
}

/** @param {string} directory @param {string} name */
function joinPath(directory, name) {
  return directory === "" ? name : `${directory}/${name}`;
}
