// The built site: every page has its title, description and Open Graph tags, and every page but 404.html a canonical
// URL and JSON-LD; articles have their two ad slots and the way back to the tool; sitemap.xml lists the right pages.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTemporaryFolder } from "./support.js";

const root = fileURLToPath(new URL("..", import.meta.url));
// Built into a temporary folder, so the tests never leave dist/ with the test address in it.
const dist = mkdtempSync(join(tmpdir(), "hff-site-"));
const siteUrl = "https://example.test";
const config = JSON.parse(readFileSync(join(root, "site", "site.json"), "utf8"));
const pagePaths = ["/", ...config.articles, ...config.footer];

/** Builds the site into `out`. @param {string} out @param {Record<string, string>} env SITE_URL, INDEXABLE */
const build = (out, env) => execFileSync("node", ["scripts/build.mjs"], { cwd: root, env: { ...process.env, DIST_DIR: out, ...env }, stdio: "pipe" });
/** @param {string} path @param {string} [folder] */
const html = (path, folder = dist) => readFileSync(join(folder, ...path.split("/").filter(Boolean), "index.html"), "utf8");
/** Copies what the build needs, for a test that adds files to it or could delete some. @param {string} copy */
const copyRepository = (copy) => {
  mkdirSync(join(copy, "scripts"), { recursive: true });
  copyFileSync(join(root, "scripts", "build.mjs"), join(copy, "scripts", "build.mjs"));
  for (const name of ["site", "src"]) {
    cpSync(join(root, name), join(copy, name), { recursive: true });
  }
};
/** @param {string} page @param {string} property */
const meta = (page, property) => new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)">`).exec(page)?.[1];

before(() => {
  // The published shape; the review-time shape ("indexable": false) is tested below.
  build(dist, { SITE_URL: siteUrl, INDEXABLE: "true" });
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
      assert.equal(meta(page, "og:image"), `${siteUrl}/og.jpg`, path);
      assert.equal(meta(page, "og:locale"), "ko_KR", path);
      assert.equal((page.match(/<h1[ >]/g) ?? []).length, 1, `${path}: one h1`);
    }
    assert.ok(existsSync(join(dist, "og.jpg")));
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

  test("a page in a folder inside site/pages/ stops the build instead of being left out", async () => {
    await withTemporaryFolder((copy) => {
      copyRepository(copy);
      const buildCopy = () => execFileSync("node", [join(copy, "scripts", "build.mjs")], { env: { ...process.env, DIST_DIR: "" }, stdio: "pipe" });
      const pages = join(copy, "site", "pages");
      mkdirSync(join(pages, "guide"));
      buildCopy();
      copyFileSync(join(pages, "why.html"), join(pages, "guide", "index.html"));
      assert.throws(buildCopy, /Error: site.pages.guide.index\.html is in a folder/);
    });
  });

  test("the mail test page shows the table from site/data/mail-test.json", () => {
    const data = JSON.parse(readFileSync(join(root, "site", "data", "mail-test.json"), "utf8"));
    const page = html("/mail-test/");
    assert.ok(!page.includes("<!-- mail-test-table -->"));
    assert.equal((page.match(/<tr class="result-/g) ?? []).length, data.rows.length);
    assert.equal((page.match(/<tr class="result-pending">/g) ?? []).length, data.rows.filter((row) => row.result === "pending").length);
  });

  test("every page says that files are not sent to a server", () => {
    for (const path of pagePaths) {
      assert.ok(html(path).includes("파일은 서버로 전송되지 않습니다"), path);
    }
  });
});

describe("site address", () => {
  /** The robots.txt of a build for that address. @param {string} address */
  const robots = (address) =>
    withTemporaryFolder((out) => {
      build(out, { SITE_URL: address, INDEXABLE: "true" });
      return readFileSync(join(out, "robots.txt"), "utf8");
    });

  test("a trailing slash or a path in SITE_URL is reduced to the origin; an empty one falls back to site.json", async () => {
    assert.match(await robots("https://example.test//"), /Sitemap: https:\/\/example\.test\/sitemap\.xml/);
    assert.match(await robots("https://example.test/sub/"), /Sitemap: https:\/\/example\.test\/sitemap\.xml/);
    assert.match(await robots(""), new RegExp(`Sitemap: ${config.url.replace(/[.]/g, "\\.")}/sitemap\\.xml`));
  });

  test("an address that is not https:// stops the build", async () => {
    await assert.rejects(robots("http://example.test"));
    await assert.rejects(robots("example.test"));
  });
});

describe("keeping the site out of search engines", () => {
  test('"indexable": false: noindex on every page and response, no sitemap, crawling still allowed', async () => {
    await withTemporaryFolder((out) => {
      build(out, { SITE_URL: siteUrl, INDEXABLE: "false" });
      for (const path of pagePaths) {
        assert.equal((html(path, out).match(/<meta name="robots" content="noindex">/g) ?? []).length, 1, path);
      }
      const headers = readFileSync(join(out, "_headers"), "utf8");
      assert.match(headers, /^\/\*\n {2}X-Robots-Tag: noindex\n/);
      assert.equal(existsSync(join(out, "sitemap.xml")), false);
      const robots = readFileSync(join(out, "robots.txt"), "utf8");
      assert.match(robots, /User-agent: \*\nAllow: \/\n/);
      assert.doesNotMatch(robots, /Disallow|Sitemap/);
    });
  });

  test("the published build has no noindex anywhere but the 404 page", () => {
    for (const path of pagePaths) {
      assert.ok(!html(path).includes('name="robots"'), path);
    }
    assert.ok(!readFileSync(join(dist, "_headers"), "utf8").includes("X-Robots-Tag"));
    assert.ok(existsSync(join(dist, "sitemap.xml")));
  });

  test("the switch is one line in site/site.json, and only true or false is accepted", async () => {
    assert.equal(typeof config.indexable, "boolean");
    for (const value of ["TRUE", "1", "yes", " true"]) {
      await assert.rejects(withTemporaryFolder((out) => build(out, { INDEXABLE: value })), undefined, value);
    }
  });
});

describe("the folder the site is built into", () => {
  // The file by which a build knows an earlier build.
  const naming = join("assets", "js", "lib", "naming.js");
  const newNaming = readFileSync(join(root, "src", "lib", "naming.js"), "utf8");

  /** What a build that stopped wrote to stderr; a build that ran fails the test. @param {() => unknown} run */
  const refusal = (run) => {
    try {
      run();
    } catch (error) {
      return String(/** @type {{ stderr?: unknown }} */ (error).stderr);
    }
    return assert.fail("the build ran");
  };

  test("the repository, a folder that contains it and a folder inside src/ or site/ are refused, and nothing is deleted", async () => {
    await withTemporaryFolder((folder) => {
      // A copy of what the build needs, with a folder around it: a build that deleted its target after all could
      // only delete this copy.
      const copy = join(folder, "around", "repository");
      copyRepository(copy);
      writeFileSync(join(folder, "around", "keep.txt"), "keep");
      const link = join(folder, "link");
      symlinkSync(copy, link, "junction");
      /** @param {string} out */
      const buildCopy = (out) => execFileSync("node", [join(copy, "scripts", "build.mjs")], { env: { ...process.env, DIST_DIR: out }, stdio: "pipe" });
      const everything = () => readdirSync(join(folder, "around"), { recursive: true }).sort();
      const before = everything();

      for (const [out, why] of [
        [".", "it is the repository itself"],
        [copy, "it is the repository itself"],
        [link, "it is the repository itself"],
        ["..", "it contains the repository"],
        ["src", "it is inside src/ or site/"],
        ["site/pages/out", "it is inside src/ or site/"],
        [join(link, "src", "out"), "it is inside src/ or site/"]
      ]) {
        const message = refusal(() => buildCopy(out));
        assert.match(message, /^Error: Not building into /m, out);
        assert.ok(message.includes(why), `${out}: ${message}`);
        assert.deepEqual(everything(), before, out);
      }

      // The default folder: a first build, and a build over it.
      assert.match(String(buildCopy("")), /^Built \d+ page\(s\) into dist\/ /);
      writeFileSync(join(copy, "dist", "stale.html"), "stale");
      assert.match(String(buildCopy("")), /^Built \d+ page\(s\) into dist\/ /);
      assert.equal(existsSync(join(copy, "dist", "stale.html")), false);
    });
  });

  test("a folder with content of its own is refused; a new folder, an empty one and an earlier build are built into", async () => {
    await withTemporaryFolder((folder) => {
      const own = join(folder, "own");
      mkdirSync(own);
      writeFileSync(join(own, "keep.txt"), "keep");
      assert.match(refusal(() => build(own, {})), /it has content that is not an earlier build of this site \(keep\.txt\)/);
      assert.equal(readFileSync(join(own, "keep.txt"), "utf8"), "keep");
      assert.match(refusal(() => build(join(own, "keep.txt"), {})), /it is not a folder/);
      assert.equal(readFileSync(join(own, "keep.txt"), "utf8"), "keep");

      // The empty folders a stopped build leaves count as empty, but not with anything else in them, and no others do.
      for (const [path, put] of /** @type {Array<[string, (path: string) => void]>} */ ([
        [join("assets", "js", "lib", "file"), (path) => writeFileSync(path, "keep")],
        [join("assets", "js", "link"), (path) => symlinkSync(own, path, "junction")],
        [join("photos", "2026"), (path) => mkdirSync(path)]
      ])) {
        const other = mkdtempSync(join(folder, "other-"));
        mkdirSync(join(other, path, ".."), { recursive: true });
        put(join(other, path));
        assert.match(refusal(() => build(other, {})), /it has content that is not an earlier build of this site \((assets|photos)\)/, path);
        assert.ok(existsSync(join(other, path)), path);
      }

      const fresh = join(folder, "some", "folder");
      build(fresh, {});
      assert.ok(existsSync(join(fresh, "index.html")));
      writeFileSync(join(fresh, "stale.html"), "stale");
      writeFileSync(join(fresh, naming), "stale");
      chmodSync(join(fresh, naming), 0o444);
      build(fresh, {});
      assert.equal(existsSync(join(fresh, "stale.html")), false, "an earlier build is replaced whole");
      assert.equal(readFileSync(join(fresh, naming), "utf8"), newNaming);

      const empty = join(folder, "empty");
      mkdirSync(empty);
      build(empty, {});
      assert.ok(existsSync(join(empty, "index.html")));
    });
  });

  test("a build that was stopped half way can be run again", async () => {
    // Loaded into a build, this stops it before it deletes naming.js (rmSync) or copies the new one (copyFileSync).
    /** @param {string} step */
    const stopAt = (step) =>
      `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; const real = fs.${step}; fs.${step} = (path, ...rest) => (path.endsWith("naming.js") ? process.exit(9) : real(path, ...rest)); syncBuiltinESMExports();`;
    /** @param {string} out */
    const files = (out) => readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => entry.name).sort();
    await withTemporaryFolder((folder) => {
      const earlier = join(folder, "earlier");
      build(earlier, {});
      const complete = files(earlier);
      for (const [out, step, kept] of /** @type {Array<[string, string, string[]]>} */ ([
        [earlier, "rmSync", ["naming.js"]],
        [earlier, "copyFileSync", []],
        [join(folder, "new"), "copyFileSync", []]
      ])) {
        assert.throws(() => build(out, { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(stopAt(step))}` }), { status: 9 });
        const left = files(out);
        build(out, {});
        assert.deepEqual(files(out), complete);
        assert.deepEqual(left, kept);
      }
    });
  });

  test("a link is replaced by a real folder or file, and what it points to is left alone", async () => {
    await withTemporaryFolder((folder) => {
      const elsewhere = join(folder, "elsewhere");
      build(elsewhere, {});
      writeFileSync(join(elsewhere, naming), "keep");
      writeFileSync(join(elsewhere, "keep.txt"), "keep");
      const before = readdirSync(elsewhere, { recursive: true }).sort();

      // The output folder itself, a folder on the way to naming.js, and naming.js.
      for (const linked of ["", "assets", naming]) {
        const out = join(folder, "out");
        const link = join(out, linked);
        if (linked) {
          build(out, {});
          rmSync(link, { recursive: true });
        }
        symlinkSync(join(elsewhere, linked), link, linked === naming ? "file" : "junction");
        build(out, {});
        assert.equal(lstatSync(link).isSymbolicLink(), false, linked);
        assert.equal(readFileSync(join(out, naming), "utf8"), newNaming, linked);
        assert.deepEqual(readdirSync(elsewhere, { recursive: true }).sort(), before, linked);
        assert.equal(readFileSync(join(elsewhere, naming), "utf8"), "keep", linked);
        rmSync(out, { recursive: true });
      }
    });
  });
});
