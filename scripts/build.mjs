#!/usr/bin/env node
// Builds the static site into dist/. No bundler: the browser loads the ES modules of src/ as they are.
//
//   npm run build
//
// - site/pages/**/*.html are page bodies. Each starts with a JSON block between "---" lines (title, description,
//   script) and is wrapped in the layout below. site/pages/index.html becomes /, site/pages/why/index.html and
//   site/pages/why.html both become /why/ (two files for one address fail the build).
// - src/lib and src/app are copied to /assets/js/, site/styles to /assets/, site/public as it is (_headers,
//   favicon). The page script's static imports are listed as modulepreload links, so they load in parallel. There is
//   no web font: Korean system fonts render at once, and a Korean web font would delay the first paint by seconds on
//   a phone.
// - Internal links are checked; a link to a page that does not exist fails the build, except the articles of step 3
//   listed in `plannedPages`, which only warn until they are written.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const plannedPages = new Set(["/why/", "/gmail-chrome/", "/mail-test/", "/fix-broken-names/", "/submit-sites/", "/mac-app/", "/privacy/"]);
const dist = join(root, "dist");
const site = join(root, "site");

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "assets", "js"), { recursive: true });

cpSync(join(root, "src", "lib"), join(dist, "assets", "js", "lib"), { recursive: true });
cpSync(join(root, "src", "app"), join(dist, "assets", "js", "app"), { recursive: true });
cpSync(join(site, "styles"), join(dist, "assets"), { recursive: true });
cpSync(join(site, "public"), dist, { recursive: true });

const pages = listFiles(join(site, "pages")).filter((file) => file.endsWith(".html"));
const written = pages.map((file) => buildPage(file));
const addresses = new Map();
for (const [index, { path }] of written.entries()) {
  if (addresses.has(path)) {
    throw new Error(`${relative(root, pages[index])} and ${relative(root, addresses.get(path))} are both ${path}`);
  }
  addresses.set(path, pages[index]);
}
checkLinks(written);
console.log(`Built ${written.length} page(s) into ${relative(root, dist)}/`);

/** @param {string} file */
function buildPage(file) {
  const source = readFileSync(file, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!match) {
    throw new Error(`${relative(root, file)}: missing the --- metadata block`);
  }
  /** @type {{ title: string, description: string, script?: string, wide?: boolean }} */
  const meta = JSON.parse(match[1]);
  const body = source.slice(match[0].length);
  const segments = relative(join(site, "pages"), file).split(sep);
  const last = /** @type {string} */ (segments.pop()).replace(/\.html$/, "");
  if (last !== "index") {
    segments.push(last);
  }
  const path = `/${segments.map((segment) => `${segment}/`).join("")}`;

  const html = layout({ ...meta, path, body });
  const target = join(dist, ...path.split("/").filter(Boolean), "index.html");
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, html);
  return { path, html };
}

/** @param {{ title: string, description: string, script?: string, path: string, body: string }} page */
function layout({ title, description, script, path, body }) {
  const fullTitle = path === "/" ? title : `${title} · 한글 파일명 정리기`;
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/site.css">
${script ? moduleTags(script) : ""}</head>
<body>
<a class="skip-link" href="#main">본문으로 건너뛰기</a>
<header class="site-header">
  <a class="site-name" href="/">한글 파일명 정리기</a>
</header>
${body.trim()}
<footer class="site-footer">
  <p>파일은 서버로 전송되지 않습니다. 모든 처리는 이 브라우저 안에서만 일어납니다.</p>
</footer>
</body>
</html>
`;
}

/**
 * The page's module and, as modulepreload links, every module it imports statically (dynamic imports such as the
 * CP949 table stay lazy).
 * @param {string} script path under /assets/js/
 */
function moduleTags(script) {
  const seen = new Set();
  const visit = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    const source = readFileSync(join(dist, "assets", "js", path), "utf8");
    for (const [, specifier] of source.matchAll(/^import\s[^;]*?from\s+"(\.{1,2}\/[^"]+)";/gm)) {
      visit(join(dirname(path), specifier).split(sep).join("/"));
    }
  };
  visit(script);
  const preloads = [...seen].filter((path) => path !== script).map((path) => `<link rel="modulepreload" href="/assets/js/${path}">`);
  return `${preloads.join("\n")}\n<script type="module" src="/assets/js/${script}"></script>\n`;
}

/** @param {Array<{ path: string, html: string }>} written */
function checkLinks(written) {
  const missing = [];
  for (const { path, html } of written) {
    for (const [, , link] of html.matchAll(/\s(?:href|src)=(["'])(.*?)\1/g)) {
      // Other sites, mail links and in-page anchors are not checked; everything else is resolved against the page.
      if (/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(link) || link === "") {
        continue;
      }
      let href;
      try {
        href = decodeURIComponent(new URL(link, `https://site.invalid${path}`).pathname);
      } catch {
        missing.push(`${path} → ${link} (malformed)`);
        continue;
      }
      const file = href.endsWith("/") ? join(dist, href, "index.html") : join(dist, href);
      if (existsSync(file)) {
        continue;
      }
      if (plannedPages.has(href)) {
        console.warn(`warning: ${path} links to ${href}, which is not written yet`);
      } else {
        missing.push(`${path} → ${href}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`Links to missing files:\n  ${missing.join("\n  ")}`);
  }
}

/** @param {string} folder @returns {string[]} */
function listFiles(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(folder, entry.name)) : [join(folder, entry.name)]
  );
}

/** @param {string} text */
function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
