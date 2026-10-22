# 한글 파일명 정리기 (웹)

파일을 끌어다 놓으면 브라우저 안에서 한글 파일명을 Windows에서도 그대로 보이는 이름(NFC, 금지 문자·예약 이름 처리)으로 고치고, 영문 이름의 ZIP 하나(`fixed-files.zip`)로 바로 내려줍니다. 서버가 없고, 파일은 브라우저 밖으로 나가지 않습니다.

같은 규칙의 macOS 앱: [hyunseop827/hangeul-filename-fixer](https://github.com/hyunseop827/hangeul-filename-fixer)

## 원칙

1. **정적 사이트.** 파일 내용과 이름은 서버로 보내지 않습니다. 외부 요청이 없고(웹폰트도 쓰지 않음), CSP는 `script-src 'self'`·`style-src 'self'`에 Trusted Types까지 켭니다. Cloudflare Workers(정적 자산)로 배포합니다.
2. **의존성 최소.** 런타임 의존성은 0입니다. ZIP 읽기·쓰기도 직접 구현했습니다(새 파일은 무압축 저장, 드롭한 ZIP의 항목은 압축 데이터 그대로 복사). 개발 의존성은 `@playwright/test`와 배포용 `wrangler` 둘이고 버전을 고정합니다.
3. **원본은 바꾸지 않습니다.** 항상 새 ZIP을 만듭니다.
4. **선택지는 최소.** 드롭 → 표 → ZIP 받기가 전부이고, 옵션은 "구형 Windows용(CP949) ZIP도 함께 받기" 하나입니다.

## 왜 ZIP인가

디스크의 파일 이름은 보내는 길에서 바뀔 수 있습니다. 기존 Mac 앱으로 완성형(NFC)으로 고친 파일도 Chrome으로 Gmail에 첨부하면, 받은 메일의 첨부 이름이 다시 자소 분리(NFD)였습니다(2026년 6월 확인). 브라우저가 파일을 고르고 올리는 순간 이름을 바꾸면, 디스크에 어떻게 저장해 두든 막을 수 없습니다.

ZIP 안의 이름은 ZIP 파일 내용의 일부이고, 메일과 업로드는 첨부 파일의 내용을 바꾸지 않습니다. ZIP 파일 자신의 이름은 영문(`fixed-files.zip`)이라 바뀔 것이 없습니다. 그래서 이 사이트는 고친 이름을 ZIP 안에 적어 전송 경로를 통째로 우회하도록 만들었습니다. 실제 메일에서 그대로인지는 아래 [메일 왕복 스크립트](#메일-왕복-스크립트)와 사람이 직접 확인한 결과로 [/mail-test/](site/pages/mail-test.html) 표에 올립니다. 아직 확인 중입니다.

## 파일명 규칙

macOS 앱의 `Naming.swift`(원본은 Electron 시절 `electron/naming.ts`)와 같은 결과를 냅니다. [src/lib/naming.js](src/lib/naming.js)의 앞부분은 원본을 그대로 옮긴 것입니다.

- 유니코드 NFC 정규화 (확장자 포함)
- Windows 금지 문자 `\ / : * ? " < > |`와 제어 문자(U+0000–U+001F) → `_`
- 예약 이름 `CON` `PRN` `AUX` `NUL` `COM1`–`COM9` `LPT1`–`LPT9` `COM¹²³` `LPT¹²³`(확장자와 무관) → 앞에 `_`
- 앞뒤 공백(JavaScript `trim`)과 끝 마침표·공백 제거, 비면 `파일`
- 정리 후 한 폴더 안에서 이름이 겹치면(대소문자 무시, NTFS처럼) `이름 (2).ext`. 이미 맞는 이름이 우선, 폴더는 `이름 (2)`
- 경로가 길면 표에 경고만 (파일 160자, 폴더 148자 넘으면. 이름은 자르지 않음)

**사양 글과 다른 점** (Swift와 같은 결과가 우선이라 Swift를 따름): 빈 이름은 `unnamed`가 아니라 `파일`, 예약 이름은 뒤가 아니라 앞에 `_`, 제어 문자는 지우지 않고 `_`로 바꿈, 예약 이름에 `COM¹²³`·`LPT¹²³` 포함. `CONIN$`·`CONOUT$`는 Swift와 같이 예약 이름으로 보지 않습니다.

그 밖에 이 사이트가 정한 것: macOS 메타데이터(`.DS_Store`, 짝이 있는 `._x`, `__MACOSX`, `Icon\r`, `.Trashes`, `.Spotlight-V100` 등)와 심볼릭 링크, 암호화된 ZIP 항목은 ZIP에 넣지 않고 표에 "제외"로 보여 줍니다. NFC/NFD 표기만 다른 같은 폴더는 하나로 합칩니다.

## ZIP 기록 규칙

- **기본 ZIP**: 이름은 NFC UTF-8, 모든 항목에 general purpose bit 11(UTF-8 플래그). "version made by"는 Unix.
- **CP949 ZIP**: 이름을 CP949 바이트로, bit 11 끔, "version made by"는 MS-DOS(7-Zip은 Unix에서 만든 항목의 비UTF-8 이름을 UTF-8로 읽기 때문). CP949로 쓸 수 없는 글자는 `_`로 바꾸고 표에 경고. CP949 표는 Python `cp949` 코덱에서 만들었고 WHATWG euc-kr 색인·Microsoft bestfit949와 17,048개 모두 일치합니다.
- 새 파일은 무압축 저장하고, 파일을 메모리에 복사하지 않고 Blob 조각으로 이어 붙입니다(수백 MB도 탭이 멈추지 않게 CRC 계산 중 16ms마다 양보). 드롭한 ZIP의 항목은 압축 데이터·CRC·시간·속성을 그대로 복사하고 이름만 새로 씁니다.
- 시간은 원본 유지: DOS 시간(로컬) + 0x5455 확장 타임스탬프(UTC). ZIP64는 필요할 때만.
- 드롭한 ZIP의 이름은 UTF-8 플래그, 0x7075 Unicode Path, 플래그 없는 UTF-8(Mac), CP949(Windows), CP437 순으로 판별하고, 한 번 깨져 저장된 이름(UTF-8을 CP949·CP437·Latin-1로 읽은 것 등)은 되돌릴 수 있으면 되돌립니다.

## 구조

```text
src/lib/        규칙과 ZIP (브라우저와 Node 공용, 의존성 없음)
  naming.js       파일명 규칙 (Naming.swift와 같은 결과) + 표에 쓸 변경 이유
  plan.js         폴더 트리, 충돌 번호, 제외, 경고, CP949 이름
  zip-write.js    ZIP 쓰기 (UTF-8 / CP949, ZIP64, 원본 항목 복사)
  zip-read.js     드롭한 ZIP 읽기 (Blob.slice, 압축 해제 없음)
  zip-names.js    ZIP 이름 인코딩 판별과 깨진 이름 복원
  cp949.js        CP949 인코딩·디코딩 (표는 cp949-table.js, 필요할 때만 불러옴)
  crc32.js        CRC-32 (slicing-by-8, 스트리밍)
src/app/        도구 화면 (드롭 수집, 표, 다운로드), 모든 페이지의 화면 테마 메뉴(theme.js)
site/           페이지(site/pages), 스타일, 정적 파일(_headers, og.jpg), 사이트 설정(site.json), 메일 표 데이터
scripts/        빌드, 로컬 서버, ZIP 검사기, Swift 대조, 메일 왕복, 수동 확인 꾸러미, CP949 표·OG 이미지 생성
test/           단위·ZIP 바이트·사이트·메일 스크립트 테스트 (node:test)
e2e/            브라우저 테스트 (Playwright)
```

## 개발

Node 22가 필요합니다(`.nvmrc`).

```bash
npm ci
```

```bash
npm run build
```

```bash
npm run serve
```

`npm run serve`는 `dist/`를 배포된 사이트처럼(`_headers`의 CSP와 압축 포함) http://127.0.0.1:4173 에서 보여 줍니다. 실제 Workers 런타임으로 보려면 `npm run dev:worker`(http://127.0.0.1:8787, 내 컴퓨터에서만 실행). 사이트 주소는 [site/site.json](site/site.json)의 `url` 또는 환경 변수 `SITE_URL`로 정합니다(https만 허용).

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

**Swift 대조** — macOS 앱의 `Naming.swift`를 직접 컴파일해 38만여 개 이름을 JavaScript 결과와 비교합니다. macOS와 Xcode가 필요합니다.

```bash
npm run test:swift-parity
```

**ZIP 검사기** — 아무 ZIP이나 이 사이트의 기준으로 검사합니다. CP949 ZIP은 `--cp949`, 전체 보고서는 `--json`. (`npm run inspect-zip -- 파일`은 저장소 폴더 기준 경로로 찾으니 절대 경로를 쓰세요.)

```bash
node scripts/zip-inspect.mjs ~/Downloads/fixed-files.zip
```

**Lighthouse** — `npm run serve`를 켠 상태에서 Playwright가 설치한 Chromium으로 모바일 기준을 잽니다. 2026-10-19 기준 9개 페이지 모두 성능·접근성·권장사항·SEO 100입니다.

```bash
CHROME_PATH="$(ls -d ~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/* | head -1)" npx lighthouse@13.5.0 http://127.0.0.1:4173/ --only-categories=performance,accessibility,best-practices,seo --view
```

생성물 다시 만들기: CP949 표 `npm run gen:cp949`(Python 필요), OG 이미지 `node scripts/make-og-image.mjs`(Playwright Chromium 필요).

## 사람이 직접 하는 확인

Windows 화면에서 이름이 어떻게 보이는지와 브라우저로 Gmail 웹에 첨부하는 경로는 자동 테스트로 볼 수 없습니다. 순서는 [docs/manual-checks.md](docs/manual-checks.md)에 있고, 필요한 파일(사이트와 같은 코드로 만든 ZIP 두 개, Mac식 이름의 파일, 풀었을 때 보여야 하는 이름 목록)은 아래 명령으로 `results/manual-kit/`에 만듭니다.

```bash
npm run manual-kit
```

## 메일 왕복 스크립트

[scripts/mail-roundtrip.mjs](scripts/mail-roundtrip.mjs)는 Gmail API로 `fixed-files.zip`을 보내고, 받은 메일을 다시 읽어 다음을 확인합니다. Windows 화면은 보지 않습니다.

1. 받은 메일 원본 MIME의 첨부 이름(`Content-Disposition` filename, `Content-Type` name)이 인코딩 없는 ASCII `fixed-files.zip` 그대로이고 한 번씩만 있는지
2. API로 내려받은 첨부가 보낸 ZIP과 바이트까지 같은지 (내려받지 못하면 실패)
3. 그 ZIP이 ZIP 검사기를 통과하고(이름 NFC, UTF-8 플래그, Windows 규칙) 항목 목록이 같은지

기본은 **내 주소로** 보냅니다. 이때 Gmail은 보낸 메일과 받은 메일을 한 메시지(SENT와 INBOX 라벨을 함께 단 것)로 둘 가능성이 커서, 읽어 온 것이 보낸 메일 자신일 수 있습니다. 결과 파일의 `sameMessage`에 그 여부가 남습니다. `--to 다른주소@gmail.com`으로 **다른 Gmail 계정**에 보내면 그 계정이 받은 사본을 읽어 검사하므로 더 강한 근거가 됩니다.

**메일은 `--send`를 붙여 직접 실행할 때만 보냅니다.** 그냥 실행하면 ZIP을 만들어 검사하고 보낼 메시지를 보여 주기만 하며, 네트워크에 접속하지 않습니다(테스트로 확인).

```bash
npm run mail-roundtrip
```

### 처음 한 번 준비

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 만들고 **Gmail API**를 사용 설정합니다.
2. **OAuth 동의 화면**: 사용자 유형 "외부", 게시 상태 "테스트"로 두고 **테스트 사용자에 내 Gmail 주소**(그리고 `--to`로 쓸 두 번째 Gmail 주소)를 넣습니다.
3. **사용자 인증 정보 → OAuth 클라이언트 ID → 애플리케이션 유형 "데스크톱 앱"**을 만들고, **만든 직후 뜨는 창에서 JSON을 내려받아** `scripts/mail-roundtrip.client.json`으로 저장합니다(또는 `--client 경로`). 나중에는 클라이언트 보안 비밀이 다시 보이지 않을 수 있습니다.
4. 첫 `--send` 때 브라우저가 열리고 권한(메일 보내기 `gmail.send`, 메일 읽기 `gmail.readonly`)을 묻습니다. **권한 체크박스를 모두 켜세요.** 하나라도 빠지면 스크립트가 토큰을 저장하지 않고 멈춥니다. "Google에서 확인하지 않은 앱" 경고는 내 프로젝트이므로 계속 진행하면 됩니다. 받은 refresh token은 `scripts/mail-roundtrip.local.json`(권한 600)에, `--to`로 쓴 두 번째 계정의 것은 `scripts/mail-roundtrip.receiver.local.json`에 저장됩니다. 두 번째 계정에는 메일 읽기 권한만 묻습니다.

클라이언트 JSON과 토큰 파일, Google이 붙이는 기본 이름(`client_secret_*.json`)은 `.gitignore`에 들어 있습니다. 게시 상태가 "테스트"인 앱의 refresh token은 7일 뒤 만료됩니다. 그러면 스크립트가 알아서 토큰 파일을 지우고 다시 동의를 받습니다. 권한은 [Google 계정의 서드파티 액세스](https://myaccount.google.com/permissions)에서 언제든 거둘 수 있습니다.

### 실행

```bash
node scripts/mail-roundtrip.mjs --send
```

```bash
node scripts/mail-roundtrip.mjs --send --to 다른주소@gmail.com
```

- 기본으로 보내는 ZIP은 Mac식 이름(NFD 한글, 금지 문자, 예약 이름, 폴더)을 사이트와 같은 코드로 정리해 만든 것입니다. 사이트에서 실제로 받은 ZIP을 보내려면 `--zip ~/Downloads/fixed-files.zip`. 보내기 전에 ZIP 검사기를 통과하지 못하면 보내지 않습니다.
- 메일을 보내기 전에 토큰·권한·계정을 모두 확인하므로, 설정이 잘못되면 메일이 나가기 전에 멈춥니다. 도착을 기다리는 시간은 `--timeout 초`(기본 90).
- 결과는 `results/mail-roundtrip/<시각>.json`에 저장됩니다(메일 주소는 저장하지 않고, `--zip`은 파일 이름만 남김). 검사가 모두 통과하면 종료 코드 0, 하나라도 실패하면 1, 실행 오류는 2입니다.
- `--update-table`을 붙이면 `/mail-test/` 표의 "Gmail API" 줄 중 같은 계정/다른 계정에 맞는 줄(스크립트 줄이 없으면 "Gmail API (연동 앱)"처럼 다른 방법으로 보낸 줄을 "Gmail API (스크립트)"로 바꿔 씀)([site/data/mail-test.json](site/data/mail-test.json))과 그 페이지의 날짜를 결과로 바꿉니다. 다시 빌드하면 반영됩니다.
- 보낸 테스트 메일은 받은편지함에 `[hff-roundtrip]` 제목으로 남습니다. 필요 없으면 직접 지우세요.

이 스크립트는 Gmail이 첨부 이름과 내용을 어떻게 다루는지를 확인합니다. Chrome·Safari 웹 화면에서 직접 첨부하는 경로(Chrome에서 이름이 다시 바뀌는 것으로 보이는 문제)는 API로는 재현되지 않으므로, 브라우저 줄은 사람이 직접 확인해 표에 적습니다.

## 배포 (Cloudflare Workers)

흐름: 로컬에서 feature 브랜치로 작업하고 `npm test`와 E2E로 검증한 뒤 main에 `--no-ff`로 병합하고, **main을 push하면** Workers Builds가 GitHub의 main을 받아 빌드한 뒤 `wrangler deploy`로 배포합니다. 배포되는 것은 GitHub main에 push된 커밋뿐입니다. Cloudflare에서 빌드나 테스트가 실패하면 그 배포는 올라가지 않고 **마지막으로 성공한 사이트가 그대로** 남습니다. 빌드는 됐지만 내용이 잘못 나갔다면 Cloudflare 대시보드의 배포 목록에서 이전 버전으로 되돌릴 수 있습니다.

Worker 설정은 [wrangler.jsonc](wrangler.jsonc)에 있습니다. 지금은 Worker 코드 없이 `dist/`를 정적 자산으로만 올립니다(정적 요청은 무료이고 Worker 호출 수에 들어가지 않음). 나중에 서버 기능을 붙이려면 `main`(Worker 코드)을 정하고 `"run_worker_first": ["/api/*"]`처럼 코드가 맡을 경로만 적으면, 나머지 페이지는 그대로 정적으로 나갑니다.

| Workers Builds 설정 | 값 |
| --- | --- |
| Production branch | `main` (push하면 배포) |
| Build command | `npm run check` (`npm test` → `npm run build`, 테스트가 실패하면 빌드·배포하지 않음) |
| Deploy command | `npx wrangler deploy` (저장소에 고정한 wrangler 4.151.1을 씀) |
| Root directory | `/` |
| Node | `.nvmrc`의 22 |

- 사이트 주소는 [site/site.json](site/site.json)의 `url`(지금 `https://hangeul-filename-fixer-web.hs827.workers.dev`, 2026-10-19 첫 배포에서 실제 주소와 같음을 확인)입니다. 도메인을 연결하면 여기를 그 주소로 바꾸세요(빌드 변수 `SITE_URL`로 덮어써도 됩니다).
- 문의 이메일은 [site/site.json](site/site.json)의 `email`입니다. 머리글의 "문의"와 문의·개인정보처리방침 페이지가 이 주소를 씁니다.
- 응답 헤더(CSP 등)는 [site/public/_headers](site/public/_headers)에서, 404는 `dist/404.html`(`not_found_handling: "404-page"`)에서 나옵니다. `/why`는 `/why/`로 이동합니다.
- Cloudflare 빌드 이미지(Ubuntu)에는 Python과 unzip이 있어 그 교차 확인 테스트도 빌드 때 돕니다(unzip은 `C.UTF-8` 로케일로 실행). bsdtar·ditto·Swift가 필요한 테스트는 macOS에서만 돌고 빌드 때는 건너뜁니다.
- **미리보기(non-production) 빌드는 꺼 두세요.** 켜 두면 main이 아닌 브랜치를 push할 때마다 공개 미리보기 주소가 생깁니다. 이 저장소는 feature 브랜치를 push하지 않는 흐름입니다.
- **Cloudflare Web Analytics는 켜지 마세요.** 개인정보처리방침에 "방문 통계 도구를 쓰지 않는다"고 적혀 있습니다. 광고를 붙일 때도 그 전에 방침을 고쳐야 합니다.
- 대시보드를 쓰지 않고 내 컴퓨터에서 바로 배포하려면 `npm run deploy`(`npm run check` → `wrangler deploy`, Cloudflare 로그인 필요).

### 검색 노출 막기 / 풀기

[site/site.json](site/site.json)의 `"indexable"` 한 줄로 정합니다.

- `"indexable": false` (지금, 글 검수 중): 모든 페이지에 `<meta name="robots" content="noindex">`, 모든 응답에 `X-Robots-Tag: noindex` 헤더를 붙이고 sitemap을 만들지 않습니다. robots.txt는 수집을 막지 않습니다(막으면 검색 엔진이 noindex를 읽지 못합니다).
- `"indexable": true`로 바꾸고 main에 올리면 검색에 노출되고 sitemap과 robots.txt의 `Sitemap:` 줄이 생깁니다. 공개한 뒤 Google Search Console 등에 sitemap(`/sitemap.xml`)을 제출하면 됩니다.

## 후속 작업

남은 확인, 정할 것, 처리방침에 적은 약속, 광고를 붙일 때 할 일은 [docs/follow-up.md](docs/follow-up.md)에 있습니다.

## 라이선스

아직 정하지 않았습니다. (macOS 앱의 라이선스는 광고 수익을 내는 배포를 금지하므로, 광고 자리가 있는 이 사이트에는 따로 정해야 합니다.)
