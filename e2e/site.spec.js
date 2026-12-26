// Every page of the site in a real browser: it loads with no CSP or script errors, asks nothing of other sites,
// and its links inside the site lead somewhere.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync(new URL("../site/site.json", import.meta.url), "utf8"));
const paths = ["/", ...config.articles, ...config.footer];

for (const path of paths) {
  test(`${path} loads cleanly @mobile`, async ({ page, baseURL }) => {
    const errors = [];
    const outside = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (!request.url().startsWith(`${baseURL}/`)) outside.push(request.url());
    });

    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    // The headers of site/public/_headers are sent, whatever the search setting is.
    expect(response?.headers()["content-security-policy"]).toContain("default-src 'none'");
    // While the site is being proofread ("indexable": false in site/site.json), search engines are told to stay out.
    expect(response?.headers()["x-robots-tag"]).toBe(config.indexable === false ? "noindex" : undefined);
    await expect(page.locator('meta[name="robots"][content="noindex"]')).toHaveCount(config.indexable === false ? 1 : 0);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.getByText("파일은 서버로 전송되지 않습니다").first()).toBeVisible();

    // No horizontal scrolling, also on a phone.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    // Every link inside the site answers.
    const links = await page.locator("a[href^='/']").evaluateAll((anchors) => [...new Set(anchors.map((anchor) => anchor.getAttribute("href")))]);
    for (const href of links) {
      const answer = await page.request.get(/** @type {string} */ (href));
      expect(answer.status(), href ?? "").toBe(200);
    }

    expect(outside).toEqual([]);
    expect(errors).toEqual([]);
  });
}

// The theme menu's tests read the site name's color, not <body>'s: right after loading, WebKit with a phone's
// settings reports <body>'s computed style without the page's colors, though it draws them.
const lightText = "rgb(17, 24, 39)";
const darkText = "rgb(241, 245, 249)";
/** @param {import("@playwright/test").Page} page */
const textColor = (page) => () => page.locator(".site-name").evaluate((name) => getComputedStyle(name).color);
/** @param {import("@playwright/test").Page} page */
const colorScheme = (page) => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
/** @param {import("@playwright/test").Page} page */
const themeMenu = (page) => page.getByRole("combobox", { name: "화면 테마" });

test("the theme menu picks light or dark over the system's, and the choice follows to other pages @mobile", async ({ page }) => {
  const menu = themeMenu(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(menu).toHaveValue("system");
  expect(await textColor(page)()).toBe(lightText);
  expect(await colorScheme(page)).toBe("light dark");

  await menu.selectOption("dark");
  await expect.poll(textColor(page)).toBe(darkText);
  await page.goto("/why/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(menu).toHaveValue("dark");
  expect(await textColor(page)()).toBe(darkText);
  expect(await colorScheme(page)).toBe("dark");

  // Light on a dark system, then back to the system's.
  await page.emulateMedia({ colorScheme: "dark" });
  await menu.selectOption("light");
  await expect.poll(textColor(page)).toBe(lightText);
  await page.reload();
  expect(await textColor(page)()).toBe(lightText);
  expect(await colorScheme(page)).toBe("light");
  await menu.selectOption("system");
  await expect.poll(textColor(page)).toBe(darkText);
  await page.reload();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  await expect(menu).toHaveValue("system");
});

test("going back shows the theme picked on the later page, in the page and in the menu @mobile", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await themeMenu(page).selectOption("dark");
  await page.goto("/why/");
  await themeMenu(page).selectOption("light");
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(themeMenu(page)).toHaveValue("light");
  expect(await textColor(page)()).toBe(lightText);
});

test("a theme picked in another tab reaches this one", async ({ context }) => {
  const first = await context.newPage();
  const second = await context.newPage();
  await first.goto("/");
  await second.goto("/why/");
  await themeMenu(second).selectOption("dark");
  await expect(first.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(themeMenu(first)).toHaveValue("dark");
  await themeMenu(second).selectOption("system");
  await expect(first.locator("html")).not.toHaveAttribute("data-theme");
  await expect(themeMenu(first)).toHaveValue("system");
});

test("without storage the theme menu still switches the page, and the next page follows the system @mobile", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      }
    });
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(themeMenu(page)).toHaveValue("system");
  expect(await textColor(page)()).toBe(darkText);
  await themeMenu(page).selectOption("light");
  await expect.poll(textColor(page)).toBe(lightText);
  await page.goto("/why/");
  await expect(themeMenu(page)).toHaveValue("system");
  expect(await textColor(page)()).toBe(darkText);
  expect(errors).toEqual([]);
});

test("without JavaScript the theme menu, which could do nothing, is not shown", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "바로 가기" }).getByRole("link", { name: "Mac 앱" })).toBeVisible();
  await expect(page.locator(".theme-switch")).toBeHidden();
  await context.close();
});

test("the tables' columns are never narrower than a word @mobile", async ({ page }) => {
  let tables = 0;
  for (const path of paths) {
    await page.goto(path);
    const { count, split } = await page.evaluate(() => {
      const found = [...document.querySelectorAll(".data-table")];
      const split = [];
      for (const table of found) {
        const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode;
          for (const word of text.data.matchAll(/[\p{L}\p{N}]+/gu)) {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            // One box a line: a word on two lines was cut.
            if (new Set([...range.getClientRects()].map((box) => box.top)).size > 1) split.push(word[0]);
          }
        }
      }
      return { count: found.length, split };
    });
    tables += count;
    expect(split, path).toEqual([]);
  }
  expect(tables).toBeGreaterThan(0);
});

test("an unknown address shows the 404 page", async ({ page }) => {
  const response = await page.goto("/no-such-page/");
  expect(response?.status()).toBe(404);
  await expect(page.locator("h1")).toHaveText("페이지를 찾을 수 없습니다");
  await expect(page.locator('meta[name="robots"][content="noindex"]')).toHaveCount(1);
});

test("an address without its closing slash is sent on to the one with it", async ({ request }) => {
  const response = await request.get("/why", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers()["location"]).toBe("/why/");
});

test("images and other files carry the same search setting", async ({ request }) => {
  for (const path of ["/og.jpg", "/assets/site.css", "/robots.txt"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["x-robots-tag"], path).toBe(config.indexable === false ? "noindex" : undefined);
    if (path === "/og.jpg") {
      expect(response.headers()["content-type"]).toBe("image/jpeg");
    }
  }
});
