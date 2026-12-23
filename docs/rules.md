# 파일명과 ZIP 규칙

이 사이트가 왜 ZIP으로 내려 주는지, 이름을 어떻게 고치는지, ZIP을 어떻게 쓰는지를 적은 문서입니다. 코드는 [src/lib/](../src/lib/)에 있습니다.

## 왜 ZIP인가

디스크의 파일 이름은 보내는 길에서 바뀔 수 있습니다. 기존 Mac 앱으로 완성형(NFC)으로 고친 파일도 Chrome으로 Gmail에 첨부하면, 받은 메일의 첨부 이름이 다시 자소 분리(NFD)였습니다(2026년 6월 확인). 브라우저가 파일을 고르고 올리는 순간 이름을 바꾸면, 디스크에 어떻게 저장해 두든 막을 수 없습니다.

ZIP 안의 이름은 ZIP 파일 내용의 일부이고, 메일과 업로드는 첨부 파일의 내용을 바꾸지 않습니다. ZIP 파일 자신의 이름은 영문(`fixed-files.zip`)이라 바뀔 것이 없습니다. 그래서 이 사이트는 고친 이름을 ZIP 안에 적어 전송 경로를 통째로 우회하도록 만들었습니다. 실제 메일에서 그대로인지는 [메일 왕복 스크립트](mail-roundtrip.md)와 [사람이 직접 확인한](manual-checks.md) 결과로 [/mail-test/](../site/pages/mail-test.html) 표에 올립니다. 아직 확인 중입니다.

## 파일명 규칙

macOS 앱의 `Naming.swift`(원본은 Electron 시절 `electron/naming.ts`)와 같은 결과를 냅니다. [src/lib/naming.js](../src/lib/naming.js)의 앞부분은 원본을 그대로 옮긴 것입니다.

- 유니코드 NFC 정규화 (확장자 포함)
- Windows 금지 문자 `\ / : * ? " < > |`와 제어 문자(U+0000–U+001F) → `_`
- 예약 이름 `CON` `PRN` `AUX` `NUL` `COM1`–`COM9` `LPT1`–`LPT9` `COM¹²³` `LPT¹²³`(확장자와 무관) → 앞에 `_`
- 앞뒤 공백(JavaScript `trim`)과 끝 마침표·공백 제거, 비면 `파일`
- 정리 후 한 폴더 안에서 이름이 겹치면(대소문자 무시, NTFS처럼) `이름 (2).ext`. 이미 맞는 이름이 우선, 폴더는 `이름 (2)`
- 경로가 길면 표에 경고만 (파일 160자, 폴더 148자 넘으면. 이름은 자르지 않음)

**사양 글(이 저장소에는 없음)과 다른 점** (Swift와 같은 결과가 우선이라 Swift를 따름): 빈 이름은 `unnamed`가 아니라 `파일`, 예약 이름은 뒤가 아니라 앞에 `_`, 제어 문자는 지우지 않고 `_`로 바꿈, 예약 이름에 `COM¹²³`·`LPT¹²³` 포함. `CONIN$`·`CONOUT$`는 Swift와 같이 예약 이름으로 보지 않습니다.

그 밖에 이 사이트가 정한 것: macOS 메타데이터(`.DS_Store`, 짝이 있는 `._x`, `__MACOSX`, `Icon\r`, `.Trashes`, `.Spotlight-V100` 등)와 심볼릭 링크, 암호화된 ZIP 항목은 ZIP에 넣지 않고 표에 "제외"로 보여 줍니다. NFC/NFD 표기만 다른 같은 폴더는 하나로 합칩니다.

## ZIP 기록 규칙

- **기본 ZIP**: 이름은 NFC UTF-8, 모든 항목에 general purpose bit 11(UTF-8 플래그). "version made by"는 새 파일은 Unix, 드롭한 ZIP에서 복사한 항목은 원본의 값 그대로.
- **CP949 ZIP**: 이름을 CP949 바이트로, bit 11 끔, "version made by"는 MS-DOS(7-Zip은 Unix에서 만든 항목의 비UTF-8 이름을 UTF-8로 읽기 때문). CP949로 쓸 수 없는 글자는 `_`로 바꾸고 표에 경고. CP949 표는 Python `cp949` 코덱에서 만들었고 WHATWG euc-kr 색인·Microsoft bestfit949와 17,048개 모두 일치합니다.
- 새 파일은 무압축 저장하고, 파일을 메모리에 복사하지 않고 Blob 조각으로 이어 붙입니다(수백 MB도 탭이 멈추지 않게 CRC 계산 중 16ms마다 양보). 드롭한 ZIP의 항목은 압축 데이터·CRC·시간·속성을 그대로 복사하고 이름만 새로 씁니다.
- 시간은 원본 유지: DOS 시간(로컬) + 0x5455 확장 타임스탬프(UTC). ZIP64는 필요할 때만.
- 드롭한 ZIP의 이름은 UTF-8 플래그, 0x7075 Unicode Path, 플래그 없는 UTF-8(Mac), CP949(Windows), CP437 순으로 판별하고, 한 번 깨져 저장된 이름(UTF-8을 CP949·CP437·Latin-1로 읽은 것 등)은 되돌릴 수 있으면 되돌립니다.
