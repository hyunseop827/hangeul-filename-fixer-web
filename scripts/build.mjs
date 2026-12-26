#!/usr/bin/env node
// Builds the static site into dist/. No bundler: the browser loads the ES modules of src/ as they are.
//
//   npm run build                       # site address from site/site.json, into dist/
//   SITE_URL=https://example.kr npm run build
//   DIST_DIR=some/folder npm run build  # elsewhere (the tests build into a temporary folder)
//
// The output folder is replaced whole. So the build only takes a folder that does not exist yet, is empty, or holds an
// earlier build (it has assets/js/lib/naming.js), and never the repository, a folder that contains it, or a folder
// inside src/ or site/. With anything else it stops before it deletes a file. A build that was stopped half way must
// leave such a folder as well: so naming.js is the last file deleted and the first one copied, and the empty folders on
// the way to it, all there is in between, count as empty.
//
// - site/pages/*.html are page bodies. Each starts with a JSON block between "---" lines and is wrapped in the
//   layout below. site/pages/index.html becomes /, site/pages/why.html becomes /why/; a page in a folder there stops
//   the build. Metadata: title, description, type ("tool", "article" or "page"), nav (short name for menus),
//   published and updated (YYYY-MM-DD), script (a module under src/), file (an output file name instead of
//   /path/index.html, for 404.html; the build stops if two pages have the same), noindex.
// - Articles get the article frame: ad slots above and below, the date, a box leading to the tool, other articles.
//   A "page" gets the same column without those; the tool page is written whole.
// - "<!-- mail-test-table -->" in a page is replaced by the table of site/data/mail-test.json,
//   "<!-- article-titles -->" by the articles' titles, and "<!-- contact-email -->" by a mail link to "email" in
//   site/site.json (the header's 문의 links there too).
// - Every page's header has the theme menu (자동, 라이트, 다크) of src/app/theme.js, a classic script in <head> that
//   applies the stored choice before the page is drawn. Without JavaScript the menu would do nothing, so
//   site/styles/noscript.css hides it.
// - Every page gets Open Graph and Twitter tags, and every page without "noindex" a canonical URL and JSON-LD. The
//   same pages are in sitemap.xml, which robots.txt names.
// - "indexable": false in site/site.json keeps the whole site out of search engines (while the articles are being
//   proofread): every page gets a noindex meta tag and every response an X-Robots-Tag header, and there is no
//   sitemap. robots.txt still allows crawling, or crawlers could not see the noindex. Set it to true to publish.
//   INDEXABLE=true|false overrides it for one build (the tests build both ways).
// - src/lib and src/app are copied to /assets/js/, site/styles to /assets/, site/public as it is (_headers,
//   favicon, og.jpg). The page script's static imports are listed as modulepreload links, so they load in
//   parallel. There is no web font: Korean system fonts render at once, and a Korean web font delayed the first
//   paint by seconds on a phone.
// - Internal links are checked; a link to a file that does not exist fails the build.
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const site = join(root, "site");
/** @type {{ name: string, url: string, indexable: boolean, author: { name: string, url: string }, email: string, articles: string[], footer: string[] }} */
const config = JSON.parse(readFileSync(join(site, "site.json"), "utf8"));
const indexable = indexSetting(process.env.INDEXABLE, config.indexable);
const dist = outputFolder(process.env.DIST_DIR || "dist");
const siteUrl = siteOrigin(process.env.SITE_URL || config.url);
// A typo here would send every question nowhere (or add a cc, through "?cc="), so the build stops on anything that
// is not a plain address.
if (typeof config.email !== "string" || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(config.email)) {
  throw new Error(`"email" in site/site.json must be an e-mail address (got ${JSON.stringify(config.email)})`);
}
const mailto = `mailto:${escapeHtml(config.email)}`;
const mailLink = `<a href="${mailto}">${escapeHtml(config.email)}</a>`;
// The site's mark, drawn after the macOS app's icon: a page with 한 and a green check on the app's indigo.
const logo = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#4f46e5"/><path d="M10 6h8.5l5.5 5.5V24a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" fill="#fff"/><path d="M18.5 6v5.5H24z" fill="#c7d2fe"/><text x="15.5" y="22" fill="#1e2a4a" font-size="10" font-weight="800" text-anchor="middle">한</text><circle cx="24" cy="24" r="5.5" fill="#16a34a" stroke="#4f46e5" stroke-width="1.5"/><path d="m21.6 24 1.6 1.6 3-3.2" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// The theme menu: a native select, so it opens the system's own menu and works with a keyboard and screen readers.
// The icon shows the choice (site.css picks it from data-theme on <html>); a phone shows only the icon. Without
// autocomplete="off", a browser that reloads a page on Back would put the menu's old value back over theme.js's.
const themeSwitch = `<div class="theme-switch">
    <svg class="theme-icon is-system" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor"/></svg>
    <svg class="theme-icon is-light" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="3"/><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3.05 3.05l1.06 1.06M11.89 11.89l1.06 1.06M3.05 12.95l1.06-1.06M11.89 4.11l1.06-1.06"/></g></svg>
    <svg class="theme-icon is-dark" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
    <select id="theme-select" aria-label="화면 테마" title="화면 테마" autocomplete="off"><option value="system">자동</option><option value="light">라이트</option><option value="dark">다크</option></select>
    <svg class="theme-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </div>`;

/**
 * @typedef {object} PageMeta
 * @property {string} title
 * @property {string} description
 * @property {"tool" | "article" | "page"} type
 * @property {string} [nav]
 * @property {string} [published]
 * @property {string} [updated]
 * @property {string} [script]
 * @property {string} [file]
 * @property {boolean} [noindex]
 * @typedef {PageMeta & { path: string, body: string, source: string }} Page
 */

clearOutputFolder();
mkdirSync(join(dist, "assets", "js", "lib"), { recursive: true });

// naming.js first (see above). force: false leaves it alone after that: to replace a file, cpSync may delete it first.
copyFileSync(join(root, "src", "lib", "naming.js"), join(dist, "assets", "js", "lib", "naming.js"));
cpSync(join(root, "src", "lib"), join(dist, "assets", "js", "lib"), { recursive: true, force: false });
cpSync(join(root, "src", "app"), join(dist, "assets", "js", "app"), { recursive: true });
cpSync(join(site, "styles"), join(dist, "assets"), { recursive: true });
cpSync(join(site, "public"), dist, { recursive: true });

const pageFiles = readdirSync(join(site, "pages"), { recursive: true }).filter((name) => name.endsWith(".html"));
const nested = pageFiles.find((name) => dirname(name) !== ".");
if (nested) {
  throw new Error(`${join("site", "pages", nested)} is in a folder; a page has to be directly in site/pages/`);
}
const pages = pageFiles.map((name) => readPage(join(site, "pages", name)));
const byPath = new Map();
for (const page of pages) {
  const key = page.file ?? page.path;
  if (byPath.has(key)) {
    throw new Error(`${relative(root, page.source)} and ${relative(root, byPath.get(key).source)} are both ${key}`);
  }
  byPath.set(key, page);
}
for (const path of [...config.articles, ...config.footer]) {
  if (!byPath.has(path)) {
    throw new Error(`site/site.json lists ${path}, which has no page`);
  }
}

const written = pages.map((page) => {
  const html = layout(page);
  const target = page.file ? join(dist, page.file) : join(dist, ...page.path.split("/").filter(Boolean), "index.html");
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, html);
  return { path: page.path, html };
});
if (indexable) {
  writeFileSync(join(dist, "sitemap.xml"), sitemap());
  writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n`);
} else {
  writeFileSync(join(dist, "robots.txt"), `# Not indexed while being proofread ("indexable" in site/site.json).\nUser-agent: *\nAllow: /\n`);
  // The header reaches search engines for every file, PDFs and images included, not only for HTML.
  const headers = readFileSync(join(dist, "_headers"), "utf8").replaceAll("\r\n", "\n");
  const withNoindex = headers.replace(/^\/\*[ \t]*\n/m, "/*\n  X-Robots-Tag: noindex\n");
  if (withNoindex === headers) {
    throw new Error('site/public/_headers needs a "/*" rule to add X-Robots-Tag to');
  }
  writeFileSync(join(dist, "_headers"), withNoindex);
}
checkLinks(written);
console.log(`Built ${written.length} page(s) into ${relative(root, dist)}/ for ${siteUrl}${indexable ? "" : " — not indexed (indexable: false)"}`);

/** @param {string} file @returns {Page} */
function readPage(file) {
  const source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!match) {
    throw new Error(`${relative(root, file)}: missing the --- metadata block`);
  }
  /** @type {PageMeta} */
  const meta = JSON.parse(match[1]);
  const name = basename(file, ".html");
  const path = name === "index" ? "/" : `/${name}/`;
  return { ...meta, path, body: source.slice(match[0].length).trim(), source: file };
}

/** @param {Page} page */
function layout(page) {
  const fullTitle = page.path === "/" ? page.title : `${page.title} · ${config.name}`;
  const url = `${siteUrl}${page.path}`;
  // Functions, not strings: "$&" and the like in a text must stay as they are.
  const content = (page.type === "tool" ? page.body : page.type === "article" ? articleFrame(page) : pageFrame(page))
    .replace("<!-- mail-test-table -->", () => mailTestTable(JSON.parse(readFileSync(join(site, "data", "mail-test.json"), "utf8"))))
    .replace("<!-- article-titles -->", () => articleLinks(page.path))
    .replaceAll("<!-- contact-email -->", () => mailLink);
  const navLinks = [link("/mac-app/", byPath.get("/mac-app/")?.nav ?? "Mac 앱", page.path), `<a href="${mailto}">문의</a>`];
  const footerLinks = [...config.articles, ...config.footer].map((path) => `<li>${link(path, byPath.get(path)?.nav ?? path, page.path)}</li>`);

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeHtml(page.description)}">
${page.noindex ? `<meta name="robots" content="noindex">\n` : `${indexable ? "" : `<meta name="robots" content="noindex">\n`}<link rel="canonical" href="${url}">\n`}<meta name="color-scheme" content="light dark">
<meta property="og:type" content="${page.type === "article" ? "article" : "website"}">
<meta property="og:site_name" content="${escapeHtml(config.name)}">
<meta property="og:title" content="${escapeHtml(page.title)}">
<meta property="og:description" content="${escapeHtml(page.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${siteUrl}/og.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="한글 파일명 정리기: Mac 한글 파일명을 Windows에서도 안 깨지게">
<meta property="og:locale" content="ko_KR">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/site.css">
<script src="/assets/js/app/theme.js"></script>
<noscript><link rel="stylesheet" href="/assets/noscript.css"></noscript>
${page.noindex ? "" : `<script type="application/ld+json">${jsonLd(page, url)}</script>\n`}${page.script ? moduleTags(page.script) : ""}</head>
<body>
<a class="skip-link" href="#main">본문으로 건너뛰기</a>
<header class="site-header">
  <a class="site-name" href="/">${logo}<span>${escapeHtml(config.name)}</span></a>
  <div class="header-tools">
  <nav class="site-nav" aria-label="바로 가기">${navLinks.join("")}</nav>
  ${themeSwitch}
  </div>
</header>
${content}
<footer class="site-footer">
  <p class="footer-name">${logo}<span>${escapeHtml(config.name)}</span></p>
  <nav aria-label="사이트 안내"><ul class="footer-links">${footerLinks.join("")}</ul></nav>
  <p>파일은 서버로 전송되지 않습니다. 모든 처리는 이 브라우저 안에서만 일어납니다.</p>
</footer>
</body>
</html>
`;
}

/**
 * Links to the articles, the current page left out: their titles only, or as cards with their descriptions.
 * @param {string} current @param {{ cards?: boolean }} [options]
 */
function articleLinks(current, { cards = false } = {}) {
  const items = config.articles
    .filter((path) => path !== current)
    .map((path) => byPath.get(path))
    .map((other) => `<li><a href="${other.path}">${escapeHtml(other.title)}</a>${cards ? `<span>${escapeHtml(other.description)}</span>` : ""}</li>`);
  return `<ul class="${cards ? "article-list" : "title-list"}">\n${items.join("\n")}\n</ul>`;
}

/** @param {Page} page */
function articleFrame(page) {
  return `<main id="main" class="article-page">
<article class="article">
<p class="breadcrumb"><a href="/">${escapeHtml(config.name)}</a> <span aria-hidden="true">›</span> 설명 글</p>
<div class="ad-slot" data-slot="article-top"></div>
${page.body}
${page.updated ? `<p class="updated">마지막으로 고친 날: <time datetime="${page.updated}">${koreanDate(page.updated)}</time></p>\n` : ""}<aside class="cta" aria-label="도구로 가기">
  <p><strong>지금 바로 고쳐 보세요</strong> 파일·폴더·ZIP을 넣으면 Windows용 이름으로 고친 ZIP을 드려요.</p>
  <a class="button primary" href="/">한글 파일명 정리기 열기</a>
</aside>
<div class="ad-slot" data-slot="article-bottom"></div>
</article>
<nav class="more-articles" aria-labelledby="more-articles-title">
<h2 id="more-articles-title">다른 도움말</h2>
${articleLinks(page.path, { cards: true })}
</nav>
</main>`;
}

/** The articles' column with nothing but the page's own text. @param {Page} page */
function pageFrame(page) {
  return `<main id="main" class="article-page">\n<article class="article">\n${page.body}\n</article>\n</main>`;
}

/** @param {Page} page @param {string} url */
function jsonLd(page, url) {
  const author = { "@type": "Person", name: config.author.name, url: config.author.url };
  const data =
    page.type === "tool"
      ? {
          "@context": "https://schema.org",
          "@type": "WebApplication",
          name: config.name,
          url,
          description: page.description,
          applicationCategory: "UtilitiesApplication",
          operatingSystem: "Windows, macOS, Android, iOS",
          browserRequirements: "JavaScript",
          inLanguage: "ko",
          offers: { "@type": "Offer", price: "0", priceCurrency: "KRW" },
          author
        }
      : {
          "@context": "https://schema.org",
          "@type": page.type === "article" ? "Article" : "WebPage",
          headline: page.title,
          description: page.description,
          inLanguage: "ko",
          mainEntityOfPage: url,
          ...(page.published ? { datePublished: page.published } : {}),
          ...(page.updated ? { dateModified: page.updated } : {}),
          image: `${siteUrl}/og.jpg`,
          author
        };
  // "<" is escaped so the JSON can never close the script element.
  return JSON.stringify(data).replaceAll("<", `${String.fromCharCode(92)}u003c`);
}

function sitemap() {
  const entries = pages
    .filter((page) => !page.noindex && !page.file)
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((page) => `  <url><loc>${siteUrl}${page.path}</loc>${page.updated ? `<lastmod>${page.updated}</lastmod>` : ""}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;
}

/**
 * @param {{ updated: string, rows: Array<{ browser: string, service: string, attached: string, result: "ok" | "broken" | "failed" | "pending", evidence: "manual" | "script", checked: string, note?: string }> }} data
 */
function mailTestTable(data) {
  const results = { ok: "정상", broken: "깨짐", failed: "검사 실패", pending: "확인 예정" };
  // "script" was a mail script that is gone; the row of 2026-10-19, checked with its code, keeps the label.
  const evidence = { manual: "사람이 직접", script: "메일 왕복 스크립트" };
  const rows = data.rows.map(
    (row) => `<tr class="result-${row.result}">
  <td>${escapeHtml(row.browser)}</td>
  <td>${escapeHtml(row.service)}</td>
  <td>${escapeHtml(row.attached)}</td>
  <td><strong>${results[row.result]}</strong>${row.note ? `<br><span class="cell-note">${escapeHtml(row.note)}</span>` : ""}</td>
  <td>${evidence[row.evidence]}<br><span class="cell-note">${escapeHtml(row.checked)}</span></td>
</tr>`
  );
  return `<div class="table-scroll"><table class="data-table">
<caption>메일로 보낸 한글 이름 첨부 파일의 확인 결과 (표 갱신: <time datetime="${data.updated}">${koreanDate(data.updated)}</time>)</caption>
<thead><tr><th scope="col">보낸 방법</th><th scope="col">메일</th><th scope="col">첨부한 것</th><th scope="col">결과</th><th scope="col">확인 방법</th></tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
</table></div>`;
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
    for (const [, , target] of html.matchAll(/\s(?:href|src)=(["'])(.*?)\1/g)) {
      // Other sites, mail links and in-page anchors are not checked; everything else is resolved against the page.
      if (/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(target) || target === "") {
        continue;
      }
      let href;
      try {
        href = decodeURIComponent(new URL(target, `https://site.invalid${path}`).pathname);
      } catch {
        missing.push(`${path} → ${target} (malformed)`);
        continue;
      }
      const file = href.endsWith("/") ? join(dist, href, "index.html") : join(dist, href);
      if (!existsSync(file) || !statSync(file).isFile()) {
        missing.push(`${path} → ${href}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`Links to missing files:\n  ${missing.join("\n  ")}`);
  }
}

/**
 * Whether search engines may index the site: "indexable" in site/site.json, or INDEXABLE for one build. Anything but
 * an exact true or false stops the build, so a typo can neither publish the site nor hide it by accident.
 * @param {string | undefined} override @param {unknown} setting
 */
function indexSetting(override, setting) {
  if (override !== undefined && override !== "") {
    if (override !== "true" && override !== "false") {
      throw new Error(`INDEXABLE must be "true" or "false" (got ${JSON.stringify(override)})`);
    }
    return override === "true";
  }
  if (typeof setting !== "boolean") {
    throw new Error(`"indexable" in site/site.json must be true or false (got ${JSON.stringify(setting)})`);
  }
  return setting;
}

/**
 * The scheme and host of the site's address ("https://example.kr"), from SITE_URL or site/site.json. Anything else
 * would make the canonical URLs, Open Graph tags and sitemap wrong, so the build stops instead.
 * @param {string} address
 */
function siteOrigin(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`The site address "${address}" is not a URL (set SITE_URL or "url" in site/site.json)`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`The site address must start with https:// (got ${address})`);
  }
  return url.origin;
}

/**
 * The folder the site is built into: dist/, or DIST_DIR (from the repository when it is not an absolute path). The
 * build deletes what is in that folder before it writes, so a folder that is not its to delete stops the build here
 * (see the rule at the top of this file).
 * @param {string} setting
 */
function outputFolder(setting) {
  const folder = resolve(root, setting);
  /** @param {string} why */
  const refusal = (why) =>
    new Error(`Not building into ${folder}: ${why}. The build deletes what is in its output folder, so it takes only a folder that is new, empty or an earlier build (DIST_DIR chooses another one).`);

  // Real paths: a symbolic link or another spelling of a path does not hide where the folder is.
  const target = realPath(folder);
  const repository = realPath(root);
  if (isWithin(target, repository)) {
    throw refusal(target === repository ? "it is the repository itself" : "it contains the repository");
  }
  if (isWithin(join(repository, "src"), target) || isWithin(join(repository, "site"), target)) {
    throw refusal("it is inside src/ or site/, which the build reads");
  }
  if (!existsSync(folder)) {
    return folder;
  }
  if (!statSync(folder).isDirectory()) {
    throw refusal("it is not a folder");
  }
  if (!existsSync(join(folder, "assets", "js", "lib", "naming.js")) && hasContent(folder)) {
    const names = readdirSync(folder);
    const shown = `${names.slice(0, 3).join(", ")}${names.length > 3 ? ", ..." : ""}`;
    throw refusal(`it has content that is not an earlier build of this site (${shown})`);
  }
  return folder;
}

/**
 * True when the folder holds anything but the empty folders a stopped build can leave: assets, js in it, lib in that.
 * @param {string} folder @param {string[]} [left] @returns {boolean}
 */
function hasContent(folder, [name, ...inside] = ["assets", "js", "lib"]) {
  return readdirSync(folder, { withFileTypes: true }).some((entry) => entry.name !== name || !entry.isDirectory() || hasContent(join(folder, name), inside));
}

/**
 * Deletes what is in the output folder, assets/js/lib/naming.js last (the rule at the top of this file says why). A link
 * is deleted and never followed, also when it is the output folder itself or on the way to that file.
 */
function clearOutputFolder() {
  let path = dist;
  for (const last of ["assets", "js", "lib", "naming.js"]) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      break;
    }
    for (const name of readdirSync(path)) {
      if (name !== last) {
        rmSync(join(path, name), { recursive: true, force: true });
      }
    }
    path = join(path, last);
  }
  rmSync(path, { recursive: true, force: true });
}

/** The path with symbolic links followed, as far as it exists. @param {string} path @returns {string} */
function realPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/** True when `path` is `folder` or inside it. @param {string} folder @param {string} path */
function isWithin(folder, path) {
  const steps = relative(folder, path);
  return steps !== ".." && !steps.startsWith(`..${sep}`) && !isAbsolute(steps);
}

/** A link, marked as the current page where it is one. @param {string} path @param {string} text @param {string} current */
function link(path, text, current) {
  return path === current ? `<a href="${path}" aria-current="page">${escapeHtml(text)}</a>` : `<a href="${path}">${escapeHtml(text)}</a>`;
}

/** "2026-10-19" → "2026년 10월 19일". @param {string} date */
function koreanDate(date) {
  const [year, month, day] = date.split("-").map(Number);
  return `${year}년 ${month}월 ${day}일`;
}

/** @param {string} text */
function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
