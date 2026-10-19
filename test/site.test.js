// The built site: every page has its title, description, canonical URL, Open Graph tags and JSON-LD; articles have
// their two ad slots and the way back to the tool; sitemap.xml and robots.txt list the right pages.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
// Built into a temporary folder, so the tests never leave dist/ with the test address in it.
const dist = mkdtempSync(join(tmpdir(), "hff-site-"));
const siteUrl = "https://example.test";
const config = JSON.parse(readFileSync(join(root, "site", "site.json"), "utf8"));
const pagePaths = ["/", ...config.articles, ...config.footer];

/** @param {string} path */
const html = (path) => readFileSync(join(dist, ...path.split("/").filter(Boolean), "index.html"), "utf8");
/** @param {string} page @param {string} property */
const meta = (page, property) => new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)">`).exec(page)?.[1];

before(() => {
  // The published shape; the review-time shape ("indexable": false) is tested below.
  execFileSync("node", ["scripts/build.mjs"], { cwd: root, env: { ...process.env, SITE_URL: siteUrl, DIST_DIR: dist, INDEXABLE: "true" }, stdio: "pipe" });
});
after(() => rmSync(dist, { recursive: true, force: true }));

describe("site build", () => {
  test("every page has a title, a description, a canonical URL and Open Graph tags", () => {
    for (const path of pagePaths) {
      const page = html(path);
      assert.match(page, /<html lang="ko">/, path);
      assert.match(page, /<title>[^<]{5,}<\/title>/, path);
      assert.ok((meta(page, "description") ?? "").length >= 30, `${path}: description`);
      assert.ok(page.includes(`<link rel="canonical" href="${siteUrl}${path}">`), `${path}: canonical`);
      assert.equal(meta(page, "og:url"), `${siteUrl}${path}`, path);
      assert.equal(meta(page, "og:image"), `${siteUrl}/og.png`, path);
      assert.equal(meta(page, "og:locale"), "ko_KR", path);
      assert.equal((page.match(/<h1[ >]/g) ?? []).length, 1, `${path}: one h1`);
    }
    assert.ok(existsSync(join(dist, "og.png")));
  });

  test("JSON-LD parses and cannot end its script element early", () => {
    for (const path of pagePaths) {
      const page = html(path);
      const match = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(page);
      assert.ok(match, path);
      const data = JSON.parse(match[1]);
      assert.equal(data["@context"], "https://schema.org");
      assert.equal(data["@type"], path === "/" ? "WebApplication" : config.articles.includes(path) ? "Article" : "WebPage", path);
      assert.ok(!match[1].includes("<"), path);
    }
  });

  test("articles have an ad slot above and below, a date, and the way back to the tool", () => {
    for (const path of config.articles) {
      const page = html(path);
      assert.equal((page.match(/<div class="ad-slot" data-slot="article-(top|bottom)"><\/div>/g) ?? []).length, 2, path);
      assert.ok(page.indexOf('data-slot="article-top"') < page.indexOf("<h1"), `${path}: top slot above the title`);
      assert.match(page, /마지막으로 고친 날: <time datetime="\d{4}-\d{2}-\d{2}">/, path);
      assert.match(page, /<a class="button primary" href="\/">한글 파일명 정리기 열기<\/a>/, path);
      // Other articles are listed, but not the page itself.
      assert.ok(!page.includes(`<li><a href="${path}">`), path);
    }
  });

  test("the tool page lists every article and keeps its script", () => {
    const page = html("/");
    for (const path of config.articles) {
      assert.ok(page.includes(`<li><a href="${path}">`), path);
    }
    assert.match(page, /<script type="module" src="\/assets\/js\/app\/main\.js"><\/script>/);
    assert.ok(!page.includes("ad-slot"), "no ad slot on the tool page");
  });

  test("every page's header links to the Mac app and the contact email and has the theme menu", () => {
    for (const path of [...pagePaths, "/404.html"]) {
      const page = path === "/404.html" ? readFileSync(join(dist, "404.html"), "utf8") : html(path);
      const header = /<header class="site-header">([\s\S]*?)<\/header>/.exec(page)?.[1] ?? "";
      const links = [...header.matchAll(/<a [^>]*href="([^"]+)"/g)].map((match) => match[1]);
      assert.deepEqual(links, ["/", "/mac-app/", `mailto:${config.email}`], path);
      assert.match(header, /<select id="theme-select" aria-label="화면 테마"[^>]*><option value="system">자동<\/option><option value="light">라이트<\/option><option value="dark">다크<\/option><\/select>/, path);
      // A classic script in <head>, so a stored theme is on <html> before anything is drawn.
      const head = page.slice(0, page.indexOf("</head>"));
      assert.ok(head.includes('<script src="/assets/js/app/theme.js"></script>'), path);
      assert.ok(head.includes('<noscript><link rel="stylesheet" href="/assets/noscript.css"></noscript>'), path);
    }
  });

  test("the contact email from site/site.json is on the contact and privacy pages", () => {
    for (const path of ["/contact/", "/privacy/"]) {
      const page = html(path);
      assert.ok(page.includes(`<a href="mailto:${config.email}">${config.email}</a>`), path);
      assert.ok(!page.includes("<!-- contact-email -->"), path);
    }
  });

  test("the dark palette is the same for the system's dark mode and for a picked dark theme", () => {
    const css = readFileSync(join(root, "site", "styles", "site.css"), "utf8");
    const system = /@media \(prefers-color-scheme: dark\) \{\n {2}:root:not\(\[data-theme="light"\]\) \{\n([\s\S]*?)\n {2}\}\n\}/.exec(css)?.[1];
    const picked = /\n:root\[data-theme="dark"\] \{\n {2}color-scheme: dark;\n([\s\S]*?)\n\}/.exec(css)?.[1];
    /** @param {string | undefined} block */
    const declarations = (block) => (block ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
    assert.ok(declarations(system).length >= 20);
    assert.deepEqual(declarations(picked), declarations(system));
    // Every color the dark palette sets is one the light palette has (a misspelled name would change nothing).
    const light = /\n:root \{\n([\s\S]*?)\n\}/.exec(css)?.[1];
    /** @param {string | undefined} block */
    const names = (block) => declarations(block).map((line) => line.split(":")[0]);
    const lightNames = new Set(names(light));
    assert.ok(lightNames.size >= 20);
    assert.deepEqual(names(system).filter((name) => !lightNames.has(name)), []);
  });

  test("sitemap.xml lists the indexable pages; robots.txt points to it; 404 is not indexed", () => {
    const sitemap = readFileSync(join(dist, "sitemap.xml"), "utf8");
    const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].slice(siteUrl.length)).sort();
    assert.deepEqual(listed, [...pagePaths].sort());
    assert.match(sitemap, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    assert.equal(readFileSync(join(dist, "robots.txt"), "utf8"), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n`);

    const notFound = readFileSync(join(dist, "404.html"), "utf8");
    assert.match(notFound, /<meta name="robots" content="noindex">/);
    assert.ok(!notFound.includes("rel=\"canonical\""));
  });

  test("the mail test page shows the table from site/data/mail-test.json", () => {
    const data = JSON.parse(readFileSync(join(root, "site", "data", "mail-test.json"), "utf8"));
    const page = html("/mail-test/");
    assert.ok(!page.includes("<!-- mail-test-table -->"));
    assert.equal((page.match(/<tr class="result-/g) ?? []).length, data.rows.length);
    assert.equal((page.match(/<tr class="result-pending">/g) ?? []).length, data.rows.filter((row) => row.result === "pending").length);
  });

  test("no page says anything is sent to a server", () => {
    for (const path of pagePaths) {
      assert.ok(html(path).includes("파일은 서버로 전송되지 않습니다"), path);
    }
  });
});

describe("site address", () => {
  /** @param {Record<string, string>} env */
  const build = (env) => {
    const out = mkdtempSync(join(tmpdir(), "hff-site-address-"));
    try {
      execFileSync("node", ["scripts/build.mjs"], { cwd: root, env: { ...process.env, DIST_DIR: out, INDEXABLE: "true", ...env }, stdio: "pipe" });
      return readFileSync(join(out, "robots.txt"), "utf8");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  };

  test("a trailing slash or a path in SITE_URL is reduced to the origin; an empty one falls back to site.json", () => {
    assert.match(build({ SITE_URL: "https://example.test//" }), /Sitemap: https:\/\/example\.test\/sitemap\.xml/);
    assert.match(build({ SITE_URL: "https://example.test/sub/" }), /Sitemap: https:\/\/example\.test\/sitemap\.xml/);
    assert.match(build({ SITE_URL: "" }), new RegExp(`Sitemap: ${config.url.replace(/[.]/g, "\\.")}/sitemap\\.xml`));
  });

  test("an address that is not https:// stops the build", () => {
    assert.throws(() => build({ SITE_URL: "http://example.test" }));
    assert.throws(() => build({ SITE_URL: "example.test" }));
  });
});

describe("keeping the site out of search engines", () => {
  test('"indexable": false: noindex on every page and response, no sitemap, crawling still allowed', () => {
    const out = mkdtempSync(join(tmpdir(), "hff-site-noindex-"));
    try {
      execFileSync("node", ["scripts/build.mjs"], { cwd: root, env: { ...process.env, SITE_URL: siteUrl, DIST_DIR: out, INDEXABLE: "false" }, stdio: "pipe" });
      for (const path of pagePaths) {
        const page = readFileSync(join(out, ...path.split("/").filter(Boolean), "index.html"), "utf8");
        assert.equal((page.match(/<meta name="robots" content="noindex">/g) ?? []).length, 1, path);
      }
      const headers = readFileSync(join(out, "_headers"), "utf8");
      assert.match(headers, /^\/\*\n {2}X-Robots-Tag: noindex\n/);
      assert.equal(existsSync(join(out, "sitemap.xml")), false);
      const robots = readFileSync(join(out, "robots.txt"), "utf8");
      assert.match(robots, /User-agent: \*\nAllow: \/\n/);
      assert.doesNotMatch(robots, /Disallow|Sitemap/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("the published build has no noindex anywhere but the 404 page", () => {
    for (const path of pagePaths) {
      assert.ok(!html(path).includes('name="robots"'), path);
    }
    assert.ok(!readFileSync(join(dist, "_headers"), "utf8").includes("X-Robots-Tag"));
    assert.ok(existsSync(join(dist, "sitemap.xml")));
  });

  test("the switch is one line in site/site.json, and only true or false is accepted", () => {
    assert.equal(typeof config.indexable, "boolean");
    const build = (env) => {
      const out = mkdtempSync(join(tmpdir(), "hff-site-switch-"));
      try {
        execFileSync("node", ["scripts/build.mjs"], { cwd: root, env: { ...process.env, DIST_DIR: out, ...env }, stdio: "pipe" });
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    };
    for (const value of ["TRUE", "1", "yes", " true"]) {
      assert.throws(() => build({ INDEXABLE: value }), undefined, value);
    }
  });
});
