# 배포 (Cloudflare Workers)

흐름: 로컬에서 feature 브랜치로 작업하고 `npm test`와 E2E로 검증한 뒤 main에 `--no-ff`로 병합하고, **main을 push하면** Workers Builds가 GitHub의 main을 받아 빌드한 뒤 `wrangler deploy`로 배포합니다. 배포되는 것은 GitHub main에 push된 커밋뿐입니다. Cloudflare에서 빌드나 테스트가 실패하면 그 배포는 올라가지 않고 **마지막으로 성공한 사이트가 그대로** 남습니다. 빌드는 됐지만 내용이 잘못 나갔다면 Cloudflare 대시보드의 배포 목록에서 이전 버전으로 되돌릴 수 있습니다.

Worker 설정은 [wrangler.jsonc](../wrangler.jsonc)에 있습니다. 지금은 Worker 코드 없이 `dist/`를 정적 자산으로만 올립니다(정적 요청은 무료이고 Worker 호출 수에 들어가지 않음). 나중에 서버 기능을 붙이려면 `main`(Worker 코드)을 정하고 `"run_worker_first": ["/api/*"]`처럼 코드가 맡을 경로만 적으면, 나머지 페이지는 그대로 정적으로 나갑니다.

| Workers Builds 설정 | 값 |
| --- | --- |
| Production branch | `main` (push하면 배포) |
| Build command | `npm run check` (`npm test` → `npm run build`, 테스트가 실패하면 빌드·배포하지 않음) |
| Deploy command | `npx wrangler deploy` (저장소에 고정한 wrangler 4.151.1을 씀) |
| Root directory | `/` |
| Node | `.nvmrc`의 22 |

- 사이트 주소는 [site/site.json](../site/site.json)의 `url`입니다(2026-10-19 첫 배포에서 실제 주소와 같음을 확인). 도메인을 연결하면 여기를 그 주소로 바꾸세요(빌드 변수 `SITE_URL`로 덮어써도 됩니다). 주소를 그대로 적어 둔 문서도 함께 고칩니다: [README](../README.md) 맨 위의 사이트 링크와 그림 링크, [follow-up.md](follow-up.md) 첫 문단, [manual-checks.md](manual-checks.md)의 준비. 도메인을 붙여도 `workers.dev` 주소는 [wrangler.jsonc](../wrangler.jsonc)의 `"workers_dev": true` 때문에 계속 열려 있습니다. 닫으려면 `false`로 바꾸세요.
- 문의 이메일은 [site/site.json](../site/site.json)의 `email`입니다. 머리글의 "문의"와 문의·개인정보처리방침 페이지가 이 주소를 씁니다.
- 응답 헤더(CSP 등)는 [site/public/_headers](../site/public/_headers)에서, 404는 `dist/404.html`(`not_found_handling: "404-page"`)에서 나옵니다. `/why`는 `/why/`로 이동합니다.
- Cloudflare 빌드 이미지(Ubuntu)에는 Python과 unzip이 있어 그 교차 확인 테스트도 빌드 때 돕니다(unzip은 `C.UTF-8` 로케일로 실행). bsdtar·ditto·Swift가 필요한 테스트는 macOS에서만 돌고 빌드 때는 건너뜁니다.
- **미리보기(non-production) 빌드는 꺼 두세요.** 켜 두면 main이 아닌 브랜치를 push할 때마다 공개 미리보기 주소가 생깁니다. 이 저장소는 feature 브랜치를 push하지 않는 흐름입니다.
- **버전별 주소(Version URL)는 꺼 둡니다.** 켜져 있으면 배포한 버전마다 따로 주소가 생겨 지난 버전(바뀌기 전의 개인정보처리방침 포함)이 계속 열리므로, [wrangler.jsonc](../wrangler.jsonc)에 `"preview_urls": false`를 적어 배포할 때마다 꺼진 상태로 맞춥니다.
- **Cloudflare Web Analytics는 켜지 마세요.** 개인정보처리방침에 "방문 통계 도구를 쓰지 않는다"고 적혀 있습니다. 광고를 붙일 때도 그 전에 방침을 고쳐야 합니다.
- 대시보드를 쓰지 않고 내 컴퓨터에서 바로 배포하려면 `npm run deploy`(`npm run check` → `wrangler deploy`, Cloudflare 로그인 필요).

## 검색 노출 막기 / 풀기

[site/site.json](../site/site.json)의 `"indexable"` 한 줄로 정합니다.

- `"indexable": false` (지금, 글 검수 중): 모든 페이지에 `<meta name="robots" content="noindex">`, 모든 응답에 `X-Robots-Tag: noindex` 헤더를 붙이고 sitemap을 만들지 않습니다. robots.txt는 수집을 막지 않습니다(막으면 검색 엔진이 noindex를 읽지 못합니다).
- `"indexable": true`로 바꾸고 main에 올리면 검색에 노출되고 sitemap과 robots.txt의 `Sitemap:` 줄이 생깁니다. 검색에 노출한 뒤 Google Search Console 등에 sitemap(`/sitemap.xml`)을 제출하면 됩니다.
