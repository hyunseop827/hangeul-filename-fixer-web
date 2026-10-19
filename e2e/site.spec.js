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

test("an unknown address shows the 404 page", async ({ page }) => {
  const response = await page.goto("/no-such-page/");
  expect(response?.status()).toBe(404);
  await expect(page.locator("h1")).toHaveText("페이지를 찾을 수 없습니다");
  await expect(page.locator('meta[name="robots"][content="noindex"]')).toHaveCount(1);
});

test("images and other files carry the same search setting", async ({ request }) => {
  for (const path of ["/og.png", "/assets/site.css", "/robots.txt"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["x-robots-tag"], path).toBe(config.indexable === false ? "noindex" : undefined);
  }
});
