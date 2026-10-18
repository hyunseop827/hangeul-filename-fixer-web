// The result table, built with DOM calls only (the CSP forbids anything that parses HTML from strings).
import { jamoSegments } from "../lib/naming.js";
import { exclusionHelp, exclusionLabel, formatSize, reasonHelp, reasonLabel, warningHelp, warningLabel } from "./labels.js";

/** Beyond this many rows the table stops; the ZIP still has everything. */
export const shownRowLimit = 2000;

/**
 * @param {string} tag @param {Record<string, string>} [attributes] @param {Array<Node | string>} [children]
 * @returns {HTMLElement}
 */
export function element(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "class") {
      node.className = value;
    } else {
      node.setAttribute(name, value);
    }
  }
  node.append(...children);
  return node;
}

/**
 * @param {HTMLTableSectionElement} body
 * @param {import("../lib/plan.js").Plan} plan
 * @param {{ cp949: boolean, rawMode: boolean, onRawDownload: (row: import("../lib/plan.js").PlanRow) => void }} options
 */
export function renderRows(body, plan, { cp949, rawMode, onRawDownload }) {
  const fragment = document.createDocumentFragment();
  for (const row of plan.rows.slice(0, shownRowLimit)) {
    fragment.append(renderRow(row, { cp949, rawMode, onRawDownload }));
  }
  if (plan.rows.length > shownRowLimit) {
    const rest = plan.rows.length - shownRowLimit;
    fragment.append(
      element("tr", { class: "more" }, [element("td", { colspan: "3" }, [`외 ${rest.toLocaleString("ko-KR")}개 항목은 표에 다 보이지 않지만 ZIP에는 모두 들어갑니다.`])])
    );
  }
  body.replaceChildren(fragment);
}

/**
 * @param {import("../lib/plan.js").PlanRow} row
 * @param {{ cp949: boolean, rawMode: boolean, onRawDownload: (row: import("../lib/plan.js").PlanRow) => void }} options
 */
function renderRow(row, { cp949, rawMode, onRawDownload }) {
  const changed = row.reasons.length > 0;
  const classes = ["row", row.isDirectory ? "is-folder" : "is-file", row.excluded ? "is-excluded" : changed ? "is-changed" : "is-unchanged"];
  const tr = element("tr", { class: classes.join(" ") });
  // Through the CSSOM: the CSP refuses style attributes.
  tr.style.setProperty("--depth", String(row.depth));

  // Original name, shown the way Windows tends to show it: separated jamo are highlighted.
  const original = element("span", { class: "name", title: row.originalPath });
  for (const segment of jamoSegments(row.originalName)) {
    original.append(segment.decomposed ? element("mark", { class: "jamo", title: "Windows에서 이렇게 풀어져 보일 수 있어요" }, [segment.display]) : segment.text);
  }
  tr.append(element("td", { class: "original", "data-label": "원래 이름" }, [icon(row.isDirectory), original]));

  // Fixed name.
  const fixedCell = element("td", { class: "fixed", "data-label": "바뀐 이름" });
  if (row.fixedName === null) {
    fixedCell.append(element("span", { class: "muted" }, ["ZIP에 넣지 않음"]));
  } else {
    fixedCell.append(element("span", { class: "name", title: row.fixedPath ?? "" }, [row.fixedName]));
    if (cp949 && row.cp949Path !== null) {
      const cp949Name = row.cp949Path.split("/").at(-1) ?? "";
      if (cp949Name !== row.fixedName) {
        fixedCell.append(element("span", { class: "cp949-name" }, [`CP949: ${cp949Name}`]));
      }
    }
    if (rawMode && !row.isDirectory) {
      const button = element("button", { type: "button", class: "raw-download" }, ["받기"]);
      button.setAttribute("aria-label", `${row.fixedName} 그대로 받기`);
      button.addEventListener("click", () => onRawDownload(row));
      fixedCell.append(button);
    }
  }
  if (!row.isDirectory && row.size !== undefined) {
    fixedCell.append(element("span", { class: "size" }, [formatSize(row.size)]));
  }
  tr.append(fixedCell);

  // Reasons, warnings, exclusion.
  const reasons = element("td", { class: "reasons", "data-label": "바뀐 이유" });
  const chips = element("ul", { class: "chips" });
  if (row.excluded) {
    chips.append(chip(exclusionLabel(row.excluded), exclusionHelp(row.excluded), "excluded"));
  } else if (!changed) {
    chips.append(chip("변경 없음", "이미 Windows에서 그대로 보이는 이름이라 바꾸지 않았습니다.", "unchanged"));
  }
  for (const reason of row.reasons) {
    chips.append(chip(reasonLabel(reason), reasonHelp(reason), "reason"));
  }
  for (const warning of row.warnings) {
    if (!cp949 && (warning.code === "cp949-replaced" || warning.code === "cp949-collision")) {
      continue;
    }
    chips.append(chip(warningLabel(warning), warningHelp(warning), "warning"));
  }
  reasons.append(chips);
  tr.append(reasons);
  return tr;
}

/**
 * A reason as a small button: hovering shows its explanation as a tooltip, pressing it (also on a phone, or with the
 * keyboard) shows the explanation under the reasons.
 * @param {string} label @param {string} help @param {string} kind
 */
function chip(label, help, kind) {
  const button = element("button", { type: "button", class: `chip ${kind}`, title: help, "aria-expanded": "false" }, [label]);
  button.addEventListener("click", () => {
    const cell = /** @type {HTMLElement} */ (button.closest("td"));
    const open = button.getAttribute("aria-expanded") === "true";
    for (const other of cell.querySelectorAll(".chip[aria-expanded='true']")) other.setAttribute("aria-expanded", "false");
    cell.querySelector(".chip-help")?.remove();
    if (!open) {
      button.setAttribute("aria-expanded", "true");
      cell.append(element("p", { class: "chip-help" }, [help]));
    }
  });
  return element("li", {}, [button]);
}

/** @param {boolean} isDirectory */
function icon(isDirectory) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    isDirectory ? "M1.5 3.5h4.2l1.5 1.5h7.3v8.5h-13z" : "M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3"
  );
  svg.append(path);
  return svg;
}

/**
 * @param {import("../lib/plan.js").Plan} plan
 * @returns {{ files: number, folders: number, changed: number, warned: number, excluded: number, bytes: number }}
 */
export function summarize(plan) {
  const summary = { files: 0, folders: 0, changed: 0, warned: 0, excluded: 0, bytes: 0 };
  for (const row of plan.rows) {
    if (row.excluded) {
      summary.excluded += 1;
      continue;
    }
    if (row.isDirectory) summary.folders += 1;
    else summary.files += 1;
    if (row.reasons.length > 0) summary.changed += 1;
    if (row.warnings.some((warning) => warning.code === "path-long" || warning.code === "name-long")) summary.warned += 1;
    summary.bytes += row.isDirectory ? 0 : row.size ?? 0;
  }
  return summary;
}
