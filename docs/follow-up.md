# 후속 작업

도구, 설명 글, 배포까지 1단계는 끝났습니다. 사이트(https://hangeul-filename-fixer-web.hs827.workers.dev)는 검색 노출을 막은 채(`"indexable": false`) 올라가 있습니다. 아래는 남은 일입니다. 끝난 항목은 이 문서에서 지우고, 결과는 "결과를 적는 곳"에 반영합니다.

기준: 2026년 10월 22일, main `aad6a33`.

## 1. 확인

| # | 일 | 하는 사람 | 필요한 것 | 결과를 적는 곳 |
| --- | --- | --- | --- | --- |
| 1.1 | Chrome + Gmail 웹에 `fixed-files.zip` 첨부 | Claude (Claude in Chrome) | Chrome에 Claude in Chrome 확장 연결. 내 주소로 테스트 메일을 보내는 것은 허락받음(2026-10-19) | [site/data/mail-test.json](../site/data/mail-test.json)의 "Chrome (Mac) · Gmail 웹" 줄 |
| 1.2 | Windows에서 두 ZIP 열기 | 사람 | Windows PC | `/mail-test/`의 "Windows에서 풀었을 때" 문단, 첫 화면 "궁금한 점", `/why/`·`/gmail-chrome/`의 "확인하는 중" 문구 |
| 1.3 | Safari + Gmail 웹에 첨부 | 사람 | Safari, Gmail | mail-test.json의 "Safari (Mac) · Gmail 웹" 줄 |
| 1.4 | 네이버·Daum 메일에 첨부 (선택) | 사람 | 각 메일 계정 | mail-test.json의 "네이버 메일 · Daum 메일" 줄 |
| 1.5 | 다른 Gmail 계정으로 메일 왕복 | 사람 | 두 번째 Gmail 계정, 스크립트의 OAuth 클라이언트([README](../README.md#처음-한-번-준비)) | `--update-table`이 "Gmail (다른 계정으로)" 줄을 고침 |
| 1.6 | Safari에서 4GB가 넘는 파일 읽기 | Claude가 Playwright WebKit으로 먼저, 그다음 실제 Safari | 4GB가 넘는 시험 파일 | 문제가 있으면 첫 화면 안내와 README |

1.2–1.4의 순서는 [manual-checks.md](manual-checks.md)에 있습니다. 1.5는 이렇게 실행합니다.

```bash
node scripts/mail-roundtrip.mjs --send --to 다른주소@gmail.com --update-table
```

**1.1을 할 때 알아 둘 것**
- 보낼 ZIP은 `npm run manual-kit`이 만드는 `results/manual-kit/fixed-files.zip`입니다(사이트와 같은 코드로 만듦).
- 확장의 파일 올리기 기능으로 첨부하므로 macOS 파일 선택 창을 거치지 않습니다.
  - ZIP 이름은 영문이라 이 차이가 결과에 영향을 주지 않을 것으로 봅니다(추론).
  - 한글 이름 파일을 그대로 첨부해 보는 비교(manual-checks.md 2번의 6단계)는 근거로 쓰지 않습니다.
- 받은 메일의 원본과 내려받은 첨부는 [scripts/mail-roundtrip.mjs](../scripts/mail-roundtrip.mjs)의 `checkReceived`로 검사합니다.
- 사람이 한 확인이 아니므로 확인 방법을 "사람이 직접"으로 적지 않습니다. [scripts/build.mjs](../scripts/build.mjs)의 `evidence`와 `/mail-test/`의 "표 읽는 법"에 새 종류(예: "브라우저 자동 조작")를 더한 뒤 적습니다.

## 2. 정할 것

| 일 | 메모 |
| --- | --- |
| 웹 레포의 라이선스 | macOS 앱의 라이선스는 광고 수익을 내는 배포를 금지합니다. 광고를 붙이기 전에 정해야 합니다([README](../README.md#라이선스)) |
| 검색 노출 켜기 | 글 검수가 끝나면 [site/site.json](../site/site.json)의 `"indexable"`을 `true`로 바꾸고, Google Search Console에 `/sitemap.xml`을 제출합니다([README](../README.md#검색-노출-막기--풀기)) |
| `CONIN$`·`CONOUT$`를 예약 이름으로 볼지 | 그렇게 하면 Mac 앱(Naming.swift)과 결과가 달라집니다. 바꾼다면 두 쪽을 같이 바꿉니다 |
| 처리방침 7번에 2단계 인증 문장 | 문의 메일을 받는 Gmail 계정에 2단계 인증을 쓰고 있다면 한 줄 더합니다 |

## 3. 처리방침에 적은 약속 (운영)

- 문의 메일은 **마지막으로 답장한 날부터 1년**이 지나면 받은 메일과 답장을 함께 지우고, 휴지통과 Gmail '기타 연락처'에서도 지웁니다(`/privacy/` 2·3번). 첫 문의를 받으면 정리할 날짜를 따로 적어 두세요.
- 지워 달라거나 열람을 요청받으면 늦어도 10일 안에 처리하고 결과를 알립니다(6번).
- 방침을 바꾸면 시행일을 고치고, 11번 목록에 바뀐 내용과 이전 시행일을 더합니다.

## 4. 광고를 붙일 때

1. 라이선스를 먼저 정합니다(2번).
2. AdSense는 `workers.dev` 같은 남의 하위 도메인을 사이트로 받지 않을 가능성이 높아, 따로 도메인이 필요할 수 있습니다(추론). 도메인을 연결하면 `site/site.json`의 `url`(또는 Cloudflare의 `SITE_URL`)을 바꿉니다.
3. 광고를 켜기 **전에** 처리방침을 고칩니다.
   - 5번: 광고 사업자의 쿠키
   - 8번: 맞춤형 광고와 거부 방법
   - 4번 국외 이전 표: 광고 사업자 추가
4. [site/public/_headers](../site/public/_headers)의 CSP(`default-src 'none'`, `script-src 'self'`)가 외부 광고 스크립트를 막습니다. 광고 사업자가 요구하는 주소만 열어 줍니다.
5. 광고 자리(`.ad-slot`)는 지금 설명 글의 위아래에만 있고, 첫 화면에는 없습니다. Cloudflare Web Analytics는 처리방침과 맞지 않으니 켜지 않습니다.

## 5. 작은 손질

| 일 | 위치 | 메모 |
| --- | --- | --- |
| 첫 화면 메시지의 문체 | [src/app/collect.js](../src/app/collect.js) | "넣었습니다" 등 합쇼체를 첫 화면처럼 해요체로 바꿉니다. [e2e/tool.spec.js](../e2e/tool.spec.js)의 문구도 같이 바꿉니다 |
| 링크 미리보기 이미지의 문구 | [scripts/make-og-image.mjs](../scripts/make-og-image.mjs) | "결과는 ZIP 하나로"는 CP949 ZIP을 켜면 두 개가 됩니다. 문구를 고치고 `node scripts/make-og-image.mjs`로 `site/public/og.jpg`를 다시 만듭니다 |
| `/gmail-chrome/` 검색 제목 폭 | site/pages/gmail-chrome.html | 어림 폭이 약 650px라 검색 결과에서 사이트 이름이 잘릴 수 있습니다. 검색 노출을 켠 뒤 실제 모습을 보고 정합니다 |
| 새 파일의 실행 권한 | README 또는 첫 화면 "궁금한 점" | 낱개로 넣은 파일은 브라우저가 권한을 알려 주지 않아 ZIP에 `0644`로 들어갑니다(실행 권한이 빠짐). 넣은 ZIP 안의 항목은 원래 권한을 그대로 씁니다. 고칠 수 없으니 안내할지만 정합니다 |
