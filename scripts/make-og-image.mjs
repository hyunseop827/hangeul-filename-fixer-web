#!/usr/bin/env node
// Draws the link preview image (site/public/og.jpg, 1200 × 630) with the Chromium that Playwright installs. Run it
// again after changing the text; the image is committed, so the site build does not need a browser. A JPEG, because
// the gradient made the PNG about 300 KB.
//
//   node scripts/make-og-image.mjs
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";

const target = fileURLToPath(new URL("../site/public/og.jpg", import.meta.url));

const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><style>
  body { margin: 0; width: 1200px; height: 630px; display: flex; flex-direction: column; justify-content: center;
         padding: 0 88px; box-sizing: border-box; background: linear-gradient(135deg, #4f46e5, #2563eb); color: #fff;
         font-family: -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif; }
  .site { font-size: 30px; font-weight: 700; opacity: 0.85; margin-bottom: 28px; }
  h1 { margin: 0; font-size: 72px; line-height: 1.2; letter-spacing: -0.02em; font-weight: 700; }
  .demo { margin-top: 40px; display: flex; align-items: center; gap: 24px; font-size: 40px; font-weight: 700; }
  .broken { padding: 6px 16px; border-radius: 12px; background: #fff1b8; color: #6b4200; letter-spacing: 0.06em; }
  .fixed { padding: 6px 16px; border-radius: 12px; background: #fff; color: #4f46e5; }
  .note { margin-top: 40px; font-size: 28px; opacity: 0.9; }
</style></head><body>
  <div class="site">한글 파일명 정리기</div>
  <h1>Mac 한글 파일명,<br>Windows에서도 안 깨지게</h1>
  <div class="demo"><span class="broken">ㅎㅏㄴㄱㅡㄹ.hwp</span><span>→</span><span class="fixed">한글.hwp</span></div>
  <div class="note">파일은 서버로 전송되지 않습니다 · 결과는 ZIP 하나로</div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: target, type: "jpeg", quality: 88 });
await browser.close();
console.log(`Wrote ${target}`);
