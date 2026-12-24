# 개발과 테스트

이 사이트를 만들 때 지키는 원칙, 폴더 구조, 로컬에서 띄우는 방법, 테스트 종류를 적은 문서입니다. 이름과 ZIP의 규칙은 [rules.md](rules.md), 배포는 [deploy.md](deploy.md)에 있습니다.

## 원칙

1. **정적 사이트.** 파일 내용과 이름은 서버로 보내지 않습니다. 외부 요청이 없고(웹폰트도 쓰지 않음), CSP는 `script-src 'self'`·`style-src 'self'`에 Trusted Types까지 켭니다. Cloudflare Workers(정적 자산)로 배포합니다.
2. **의존성 최소.** 런타임 의존성은 0입니다. ZIP 읽기·쓰기도 직접 구현했습니다(새 파일은 무압축 저장, 드롭한 ZIP의 항목은 압축 데이터 그대로 복사). 개발 의존성은 `@playwright/test`와 배포용 `wrangler` 둘이고 버전을 고정합니다.
3. **원본은 바꾸지 않습니다.** 결과는 항상 새로 만든 파일로 내려 줍니다(기본은 새 ZIP).
4. **선택지는 최소.** 드롭 → 표 → ZIP 받기가 기본 흐름이고, 옵션은 "구형 Windows용(CP949) ZIP도 함께 받기" 하나입니다. ZIP 없이 하나씩 받는 "파일 그대로 받기"도 있지만 메일 첨부에는 권하지 않습니다.

## 구조

```text
src/lib/        규칙과 ZIP (브라우저와 Node 공용, 의존성 없음)
  naming.js       파일명 규칙 (Naming.swift와 같은 결과) + 표에 쓸 변경 이유
  plan.js         폴더 트리, 충돌 번호, 제외, 경고, CP949 이름
  zip-write.js    ZIP 쓰기 (UTF-8 / CP949, ZIP64, 원본 항목 복사)
  zip-format.js   ZIP 쓰기와 읽기가 같이 쓰는 상수와 추가 필드 해석
  zip-read.js     드롭한 ZIP 읽기 (Blob.slice, 압축 해제 없음)
  zip-names.js    ZIP 이름 인코딩 판별과 깨진 이름 복원
  cp949.js        CP949 인코딩·디코딩 (표는 cp949-table.js, 필요할 때만 불러옴)
  crc32.js        CRC-32 (slicing-by-8, 스트리밍)
src/app/        도구 화면 (드롭 수집, 표, 다운로드), 모든 페이지의 화면 테마 메뉴(theme.js)
site/           페이지(site/pages), 스타일, 정적 파일(_headers, og.jpg), 사이트 설정(site.json), 메일 표 데이터
scripts/        빌드, 로컬 서버, ZIP 검사기, Swift 대조, 메일 왕복, 수동 확인 꾸러미, CP949 표·OG 이미지 생성
test/           단위·ZIP 바이트·사이트·메일 스크립트 테스트 (node:test)
e2e/            브라우저 테스트 (Playwright)
docs/           규칙, 개발·테스트, 배포, 메일 왕복, 사람이 직접 하는 확인, 후속 작업, README 그림(images/, 첫 화면이 바뀌면 다시 찍기)
```

## 개발

Node 22 이상이 필요합니다(`.nvmrc`는 22).

```bash
npm ci
```

```bash
npm run build
```

```bash
npm run serve
```

`npm run serve`는 `dist/`를 배포된 사이트처럼(`_headers`의 CSP와 압축 포함) http://127.0.0.1:4173 에서 보여 줍니다. 실제 Workers 런타임으로 보려면 `npm run dev:worker`(http://127.0.0.1:8787, 내 컴퓨터에서만 실행). 사이트 주소는 [site/site.json](../site/site.json)의 `url` 또는 환경 변수 `SITE_URL`로 정합니다(https만 허용).

## 테스트

**단위·ZIP 바이트·사이트 테스트** — 규칙(Swift 테스트 이식 포함), 충돌·폴더, CP949 표, ZIP 쓰기·읽기, 생성한 ZIP의 바이트 검사(모든 이름 NFC, bit 11, CP949 ZIP은 bit 11 꺼짐·CP949 디코드, 폴더 구조·시간), 사이트 빌드(태그·sitemap·광고 자리), 소스 파일 NFC 검사. 설치되어 있으면 Python `zipfile`, Info-ZIP `unzip`, `bsdtar`, macOS `ditto`로도 교차 확인합니다(없으면 그 테스트만 건너뜀).

```bash
npm test
```

Cloudflare 빌드와 같은 검사(`npm test` → `npm run build`)를 한 번에 돌리려면 `npm run check`.

**브라우저 E2E** — 파일 1개·여러 개·폴더(드롭·선택)·ZIP·CP949 옵션·개별 받기·300MB, 내려받은 ZIP을 검사기로 확인, 모든 페이지의 CSP 오류·외부 요청·가로 스크롤. Chromium, WebKit, 모바일 Chrome·Safari에서 돌고, Firefox는 `E2E_FIREFOX=1`일 때만 돕니다(Playwright의 Firefox 빌드가 macOS 27에서 실행되지 않음).

```bash
npx playwright install chromium webkit
```

```bash
npm run test:e2e
```

같은 E2E를 실제 Workers 런타임(`wrangler dev`)에 대고 돌리면 `_headers`, 404, 주소 끝 `/` 처리가 배포와 같은지 확인할 수 있습니다.

```bash
npm run test:e2e:workers
```

**Swift 대조** — macOS 앱의 `Naming.swift`를 직접 컴파일해 38만여 개 이름을 JavaScript 결과와 비교합니다. macOS와 Xcode가 필요하고, 앱 저장소를 GitHub에서 내려받으므로 git과 네트워크도 필요합니다(받아 둔 저장소를 쓰려면 `npm run test:swift-parity -- --repo 경로`).

```bash
npm run test:swift-parity
```

**ZIP 검사기** — 아무 ZIP이나 이 사이트의 기준으로 검사합니다. CP949 ZIP은 `--cp949`, 전체 보고서는 `--json`. (`npm run inspect-zip -- 파일`은 저장소 폴더 기준 경로로 찾으니 절대 경로를 쓰세요.)

```bash
node scripts/zip-inspect.mjs ~/Downloads/fixed-files.zip
```

**Lighthouse** — `npm run serve`를 켠 상태에서 Playwright가 설치한 Chromium으로 모바일 기준을 잽니다. 2026-10-19에 쟀을 때는 9개 페이지 모두 성능·접근성·권장사항·SEO 100이었습니다. 이 수치는 검색 노출 스위치(`"indexable"`)를 넣기 전에 적은 것이고 그 뒤로 고친 적이 없으니, 지금 값은 다시 재야 압니다. 지금 기본 빌드는 모든 페이지에 `noindex`가 붙어 SEO 항목이 달라질 수 있으므로, 그때와 견주려면 `INDEXABLE=true npm run build`로 만든 빌드에서 재세요.

```bash
CHROME_PATH="$(ls -d ~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/* | head -1)" npx lighthouse@13.5.0 http://127.0.0.1:4173/ --only-categories=performance,accessibility,best-practices,seo --view
```

**사람이 직접 하는 확인** — Windows 화면에서 이름이 어떻게 보이는지와 브라우저로 Gmail 웹에 첨부하는 경로는 자동 테스트로 볼 수 없습니다. 순서와 준비물(`npm run manual-kit`)은 [manual-checks.md](manual-checks.md)에 있습니다.

**메일 왕복** — Gmail API로 `fixed-files.zip`을 보내고 받은 메일을 검사하는 스크립트(`npm run mail-roundtrip`)의 준비와 실행 방법은 [mail-roundtrip.md](mail-roundtrip.md)에 있습니다.

생성물 다시 만들기: CP949 표 `npm run gen:cp949`(Python 필요), OG 이미지 `node scripts/make-og-image.mjs`(Playwright Chromium 필요).
