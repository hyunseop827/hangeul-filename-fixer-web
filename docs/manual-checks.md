# 사람이 직접 하는 확인

자동 테스트와 메일 왕복 스크립트로는 볼 수 없는 것들입니다. Windows 화면에 이름이 어떻게 보이는지, 그리고 브라우저로 Gmail 웹에 첨부할 때 이름이 어떻게 되는지입니다. 결과는 [site/data/mail-test.json](../site/data/mail-test.json)의 표(`/mail-test/` 페이지)와 첫 화면·설명 글의 "확인하는 중" 문구에 반영합니다.

## 준비 (Mac에서 1분)

```bash
npm run manual-kit
```

`results/manual-kit/`에 아래 파일이 생깁니다. ZIP은 사이트와 같은 코드로 만듭니다.

| 파일 | 쓰는 곳 |
| --- | --- |
| `fixed-files.zip` | Windows에서 열어 보기 (UTF-8 ZIP) |
| `fixed-files-cp949.zip` | Windows에서 열어 보기 (구형 Windows용) |
| `expected-names.txt` | 풀었을 때 보여야 하는 이름 |
| `mac-names/` | Mac식(자소 분리) 이름의 파일들. 사이트에 넣어 ZIP을 받을 때 씁니다 |

## 1. Windows에서 ZIP 열기 (5분)

1. `fixed-files.zip`, `fixed-files-cp949.zip`, `expected-names.txt`를 Windows PC로 옮깁니다. USB, 클라우드 드라이브, 내게 쓴 메일 어느 것이든 괜찮습니다.
2. `fixed-files.zip`을 오른쪽 클릭해 **모두 압축 풀기**를 누르고, 풀린 폴더의 이름을 `expected-names.txt`와 비교합니다.
3. 같은 ZIP을 더블클릭해 탐색기 안에서 열었을 때의 이름도 봅니다.
4. 반디집이나 7-Zip이 있으면 그것으로도 열어 봅니다.
5. `fixed-files-cp949.zip`도 같은 방법으로 봅니다. 한국어 Windows에서는 이름이 제대로 보여야 하고, `사진😀.jpg`는 `사진_.jpg`로 보이는 것이 정상입니다.

**실패의 모습**: `ㅎㅗㅇㄱㅣㄹㄷㅗㅇ`처럼 자음·모음이 풀린 이름, 또는 `怨쇱젣`처럼 알아볼 수 없는 글자.

적어 둘 것: Windows 버전(설정 → 시스템 → 정보), 연 방법(탐색기 압축 풀기, 탐색기 안에서 열기, 반디집 등), 결과, 가능하면 화면 캡처.

## 2. Chrome으로 Gmail 웹에 첨부 (Mac에서 5분)

1. Chrome에서 사이트를 열고 `mac-names/` 안의 파일과 폴더를 모두 끌어다 놓은 뒤 **정리된 파일 받기(ZIP)**로 `fixed-files.zip`을 받습니다.
2. 같은 Chrome에서 Gmail을 열어 **내게** 새 메일을 쓰고, 받은 `fixed-files.zip`을 첨부해 보냅니다.
3. 받은 메일을 열고 오른쪽 위 **⋮ → 원본 보기**를 누른 뒤 `filename=`을 찾습니다. `filename=fixed-files.zip`이 그대로여야 합니다.
4. 받은 메일의 첨부를 내려받아 ZIP 안의 이름을 검사합니다. 내려받은 파일 이름이 다르면 그 이름으로 바꿔 넣으세요.
   ```bash
   npm run inspect-zip -- ~/Downloads/fixed-files.zip
   ```
   `OK`가 나오면 안의 이름이 모두 완성형이고 UTF-8 표시가 있다는 뜻입니다.
5. (선택) 비교용으로, 결과 화면의 **파일 그대로 받기**로 `홍길동_레포트_진짜최종.hwp` 하나를 받아 Chrome + Gmail로 첨부해 보냅니다. 원본 보기의 `filename=`이 자음·모음으로 풀려 있다면, 지금까지 알려진 문제(ZIP을 쓰는 이유)가 그대로라는 뜻입니다.

## 3. Safari로 같은 것

2번을 Safari에서 똑같이 합니다.

## 4. (선택) 네이버 메일·Daum 메일

2번의 1–3을 네이버 메일과 Daum 메일에서 합니다. 원본 보기는 네이버에서는 메일 화면의 **더보기 → 원본 보기**, Daum에서는 **더보기 → 원본 보기**(메뉴 이름은 바뀔 수 있음)입니다.

## 결과 반영

결과(정상/깨짐, 날짜, 환경)를 알려 주면 [site/data/mail-test.json](../site/data/mail-test.json)의 해당 줄을 고칩니다. 해당하는 줄은 아래와 같습니다.

- "Chrome (Mac) · Gmail 웹 · 이 사이트의 fixed-files.zip"
- "Safari (Mac) · Gmail 웹 · 이 사이트의 fixed-files.zip"
- "Chrome (Mac) · 네이버 메일 · Daum 메일 · 이 사이트의 fixed-files.zip"

Windows에서 확인한 결과는 첫 화면 "궁금한 점"과 `/gmail-chrome/`·`/mail-test/`의 "확인하는 중"·"확인 예정" 문구를 고치는 근거가 됩니다.
