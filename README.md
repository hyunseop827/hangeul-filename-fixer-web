# 한글 파일명 정리기 (웹)

**사이트 바로 가기: [hangeul-filename-fixer-web.hs827.workers.dev](https://hangeul-filename-fixer-web.hs827.workers.dev)**

[![한글 파일명 정리기 홈페이지 화면](docs/images/home.jpg)](https://hangeul-filename-fixer-web.hs827.workers.dev)

위 그림을 눌러도 사이트가 열립니다.

Mac에서 만든 한글 파일명이 Windows에서 `ㅎㅏㄴㄱㅡㄹ`처럼 풀어져 보이지 않게, 브라우저 안에서 이름을 고쳐 ZIP으로 내려 주는 사이트입니다. Mac에서 만든 파일을 Windows 사용자에게 보낼 때 쓰도록 만들었습니다.

## 하는 일

- 파일이나 폴더를 끌어다 놓으면 풀어진 한글을 완성형(NFC)으로 합치고, Windows에서 못 쓰는 문자(`: ? * |` 등)와 예약 이름(`CON` 등)을 바꾸고, 겹치는 이름에는 번호를 붙입니다.
- ZIP을 넣으면 압축을 풀지 않고 안의 이름만 고칩니다. CP949로 적힌 이름도 읽고, 한 번 깨져 저장된 이름은 되돌릴 수 있으면 되돌립니다.
- 결과는 영문 이름의 ZIP(`fixed-files.zip`)으로 받습니다. 이름을 고친 파일도 Chrome으로 Gmail에 첨부하면 이름이 다시 풀어질 수 있어서, 고친 이름을 ZIP 안에 적습니다([왜 ZIP인가](docs/rules.md#왜-zip인가)).
- 파일은 서버로 보내지 않습니다. 모든 처리가 브라우저 안에서 끝나고, 원본은 바꾸지 않습니다. 무료이고 설치나 가입이 필요 없습니다.
- 옵션은 "구형 Windows용(CP949) ZIP도 함께 받기" 하나입니다.

Windows 화면에서 이름이 그대로 보이는지와 브라우저로 Gmail 웹에 ZIP을 첨부했을 때의 결과는 아직 확인 중입니다([확인 순서](docs/manual-checks.md)).

같은 규칙의 macOS 앱: [hyunseop827/hangeul-filename-fixer](https://github.com/hyunseop827/hangeul-filename-fixer)

## 구성

- 정적 사이트: HTML, CSS, JavaScript. 번들러 없이 ES 모듈을 그대로 불러오고, 웹폰트를 쓰지 않습니다.
- 런타임 의존성 0: ZIP 읽기·쓰기, CP949 인코딩, CRC-32를 직접 구현했습니다(`src/lib/`).
- 개발 의존성은 `@playwright/test`와 `wrangler` 둘이고 버전을 고정합니다.
- 응답 헤더: CSP `default-src 'none'`, `script-src 'self'`, Trusted Types(`site/public/_headers`).
- 빌드: Node 스크립트 `scripts/build.mjs`가 `site/`와 `src/`를 `dist/`로 만듭니다.
- 테스트: `node:test` 단위 테스트, Playwright 브라우저 테스트, macOS 앱의 Swift 코드와 결과 대조.
- 배포: Cloudflare Workers 정적 자산. main에 push하면 `npm run check`(테스트 → 빌드)를 거쳐 배포됩니다.

## 로컬에서 실행

Node 22 이상이 필요합니다(`.nvmrc`는 22).

```bash
npm ci
npm run build
npm run serve
```

`npm run serve`가 `dist/`를 http://127.0.0.1:4173 에서 보여 줍니다. 테스트는 `npm test`, 테스트와 빌드를 한 번에 돌리려면 `npm run check`입니다.

## 문서

- [파일명과 ZIP 규칙](docs/rules.md): 왜 ZIP인지, 이름을 고치는 규칙, ZIP을 쓰는 방식
- [개발과 테스트](docs/development.md): 원칙, 폴더 구조, 테스트 종류, ZIP 검사기
- [배포](docs/deploy.md): Cloudflare Workers 설정, 브랜치 흐름, 검색 노출 스위치
- [메일 왕복 스크립트](docs/mail-roundtrip.md): Gmail API로 ZIP을 보내고 받은 메일을 검사
- [사람이 직접 하는 확인](docs/manual-checks.md): Windows 화면과 Gmail 웹 첨부를 확인하는 순서
- [후속 작업](docs/follow-up.md): 남은 확인과 정할 것

## 라이선스

비상업 라이선스입니다. 무료로 쓰고 고치고 나눌 수 있습니다. 나눌 때는 라이선스와 저작권 표시를 함께 두어야 하고, 상업적으로 이용하려면 허락이 필요합니다. 자세한 내용은 [LICENSE](LICENSE)에 있습니다.
