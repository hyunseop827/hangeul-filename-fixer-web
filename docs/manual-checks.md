# 사람이 직접 하는 확인

자동 테스트로는 볼 수 없는 것들입니다. Windows 화면에 이름이 어떻게 보이는지, 그리고 브라우저로 Gmail 웹에 첨부할 때 이름이 어떻게 되는지입니다. 결과는 [site/data/mail-test.json](../site/data/mail-test.json)의 표(`/mail-test/` 페이지)와 첫 화면·설명 글의 "확인하는 중" 문구에 반영합니다.

## 준비 (Mac에서)

1. Mac식(자소 분리) 이름의 파일을 만듭니다. 바탕화면에 `mac-names/` 폴더가 생깁니다.
   ```bash
   node -e 'for (const name of ["과제/홍길동_레포트_진짜최종.hwp", "사진😀.jpg"]) { const file = path.join(os.homedir(), "Desktop/mac-names", name.normalize("NFD")); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, name); }'
   ```
2. Chrome에서 사이트(<https://hangeul-filename-fixer-web.hs827.workers.dev>, 또는 `npm run serve`의 <http://127.0.0.1:4173>)를 열고 `mac-names/` 안의 파일과 폴더를 모두 끌어다 놓습니다.
3. **구형 Windows용(CP949) ZIP도 함께 받기**를 켜고 **정리된 파일 받기(ZIP)** 버튼을 누릅니다. `fixed-files.zip`과 `fixed-files-cp949.zip`이 받아집니다.
4. 결과 표를 화면 캡처해 둡니다. **바뀐 이름** 칸의 이름이 ZIP을 풀었을 때 보여야 하는 이름입니다.

## 1. Windows에서 ZIP 열기 (5분)

1. `fixed-files.zip`, `fixed-files-cp949.zip`, 결과 표 캡처를 Windows PC로 옮깁니다. USB, 클라우드 드라이브, 내게 쓴 메일 어느 것이든 괜찮습니다.
2. `fixed-files.zip`을 오른쪽 클릭해 **모두 압축 풀기**를 누르고, 풀린 폴더의 이름을 결과 표의 **바뀐 이름**과 비교합니다.
3. 같은 ZIP을 더블클릭해 탐색기 안에서 열었을 때의 이름도 봅니다.
4. 반디집이나 7-Zip이 있으면 그것으로도 열어 봅니다.
5. `fixed-files-cp949.zip`도 같은 방법으로 봅니다. 한국어 Windows에서는 이름이 제대로 보여야 하고, `사진😀.jpg`는 `사진_.jpg`로 보이는 것이 정상입니다(결과 표에도 `CP949: 사진_.jpg`로 나옴).

**실패의 모습**: `ㅎㅗㅇㄱㅣㄹㄷㅗㅇ`처럼 자음·모음이 풀린 이름, 또는 `怨쇱젣`처럼 알아볼 수 없는 글자.

적어 둘 것: Windows 버전(설정 → 시스템 → 정보), 연 방법(탐색기 압축 풀기, 탐색기 안에서 열기, 반디집 등), 결과, 가능하면 화면 캡처.

## 2. Chrome으로 Gmail 웹에 첨부 (Mac에서 5분)

1. Chrome에서 `fixed-files.zip`을 받습니다(준비의 2–3단계). 준비하면서 Chrome으로 받은 것을 그대로 써도 됩니다.
2. 받은 `fixed-files.zip`을 다운로드 폴더에서 **바탕화면으로 옮깁니다**. 나중에 메일로 받을 사본과 섞이지 않게 하려는 것입니다.
3. 같은 Chrome에서 Gmail을 열어 **내게** 새 메일을 쓰고, 바탕화면의 `fixed-files.zip`을 첨부해 보냅니다.
4. 받은 메일을 열고 오른쪽 위 **⋮ → 원본 보기**를 누른 뒤 `filename=`을 찾습니다. `filename=fixed-files.zip` 또는 `filename="fixed-files.zip"`이어야 합니다.
5. 받은 메일의 첨부를 내려받습니다(다운로드 폴더에 `fixed-files.zip`이 이미 있으면 `fixed-files (1).zip`처럼 번호가 붙으니, 실제로 저장된 이름을 쓰세요). 바탕화면의 보낸 것과 바이트까지 같은지, 안의 이름이 모두 완성형인지 확인합니다.
   ```bash
   shasum -a 256 ~/Desktop/fixed-files.zip ~/Downloads/fixed-files.zip
   ```
   ```bash
   npm run inspect-zip -- ~/Downloads/fixed-files.zip
   ```
   두 해시가 같고 마지막 줄에 `OK`가 나오면 정상입니다.
6. (선택) 비교용으로, 결과 화면의 **파일 그대로 받기**를 누르고 표에서 `홍길동_레포트_진짜최종.hwp` 줄의 **받기**로 파일 하나를 받아 Chrome + Gmail로 첨부해 보냅니다. 원본 보기의 `filename=`이 자음·모음으로 풀려 있다면, 지금까지 알려진 문제(ZIP을 쓰는 이유)가 그대로라는 뜻입니다.

## 3. Safari로 같은 것

먼저 Safari **설정 → 일반**에서 **다운로드 후 '안전한' 파일 열기**를 끕니다. 켜져 있으면 Safari가 받은 ZIP을 알아서 풀어 버립니다. 그다음 2번을 Safari에서 똑같이 합니다.

## 4. (선택) 네이버 메일·Daum 메일

2번의 1–5를 네이버 메일과 Daum 메일에서 합니다. 두 곳 모두 메일 화면의 **더보기 → 원본 보기**에서 원본을 볼 수 있습니다(메뉴 이름은 바뀔 수 있음).

## 결과 반영

결과(날짜, 환경, 그리고 2번의 4–5단계가 각각 맞았는지)는 [site/data/mail-test.json](../site/data/mail-test.json)의 해당 줄에 적습니다. 이 줄들의 **정상**은 받은 메일의 첨부 이름이 `fixed-files.zip` 그대로이고, 두 해시가 같고, `inspect-zip`이 `OK`라는 뜻입니다(`/mail-test/`의 "표 읽는 법"과 같은 기준). 하나라도 틀리면 검사 실패로 적고, 어느 단계인지 함께 적습니다. 해당하는 줄은 아래와 같습니다.

- "Chrome (Mac) · Gmail 웹 · 이 사이트의 fixed-files.zip"
- "Safari (Mac) · Gmail 웹 · 이 사이트의 fixed-files.zip"
- "Chrome (Mac) · 네이버 메일 · Daum 메일 · 이 사이트의 fixed-files.zip"

표를 고치면 날짜 두 곳도 그날로 고칩니다: mail-test.json 맨 위의 `updated`(표 갱신), [site/pages/mail-test.html](../site/pages/mail-test.html) 맨 위의 `updated`(마지막으로 고친 날).

Windows에서 확인한 결과(1번)는 `/mail-test/`의 "Windows에서 풀었을 때" 문단에 적고, 첫 화면 "궁금한 점"과 `/why/`·`/gmail-chrome/`의 "확인하는 중" 문구를 고치는 근거로 씁니다. 글을 고친 페이지는 맨 위의 `updated`도 그날로 바꿉니다.
