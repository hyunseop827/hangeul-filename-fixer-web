# 메일 왕복 스크립트

[scripts/mail-roundtrip.mjs](../scripts/mail-roundtrip.mjs)는 Gmail API로 `fixed-files.zip`을 보내고, 받은 메일을 다시 읽어 다음을 확인합니다. Windows 화면은 보지 않습니다.

1. 받은 메일 원본 MIME의 첨부 이름(`Content-Disposition` filename, `Content-Type` name)이 인코딩 없는 ASCII `fixed-files.zip` 그대로이고 한 번씩만 있는지
2. API로 내려받은 첨부가 보낸 ZIP과 바이트까지 같은지 (내려받지 못하면 실패)
3. 그 ZIP이 ZIP 검사기([scripts/zip-inspect.mjs](../scripts/zip-inspect.mjs))를 통과하고(이름 NFC, UTF-8 플래그, Windows 규칙) 항목 목록이 같은지

기본은 **내 주소로** 보냅니다. 이때 Gmail은 보낸 메일과 받은 메일을 한 메시지(SENT와 INBOX 라벨을 함께 단 것)로 둘 가능성이 커서, 읽어 온 것이 보낸 메일 자신일 수 있습니다. 결과 파일의 `sameMessage`에 그 여부가 남습니다. `--to 다른주소@gmail.com`으로 **다른 Gmail 계정**에 보내면 그 계정이 받은 사본을 읽어 검사하므로 더 강한 근거가 됩니다.

**메일은 `--send`를 붙여 직접 실행할 때만 보냅니다.** 그냥 실행하면 ZIP을 만들어 검사하고 보낼 메시지를 보여 주기만 하며, 네트워크에 접속하지 않습니다(테스트로 확인).

```bash
npm run mail-roundtrip
```

## 처음 한 번 준비

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 만들고 **Gmail API**를 사용 설정합니다.
2. **OAuth 동의 화면**: 사용자 유형 "외부", 게시 상태 "테스트"로 두고 **테스트 사용자에 내 Gmail 주소**(그리고 `--to`로 쓸 두 번째 Gmail 주소)를 넣습니다.
3. **사용자 인증 정보 → OAuth 클라이언트 ID → 애플리케이션 유형 "데스크톱 앱"**을 만들고, **만든 직후 뜨는 창에서 JSON을 내려받아** `scripts/mail-roundtrip.client.json`으로 저장합니다(또는 `--client 경로`). 나중에는 클라이언트 보안 비밀이 다시 보이지 않을 수 있습니다.
4. 첫 `--send` 때 브라우저가 열리고 권한(메일 보내기 `gmail.send`, 메일 읽기 `gmail.readonly`)을 묻습니다. **권한 체크박스를 모두 켜세요.** 하나라도 빠지면 스크립트가 토큰을 저장하지 않고 멈춥니다. "Google에서 확인하지 않은 앱" 경고는 내 프로젝트이므로 계속 진행하면 됩니다. 받은 refresh token은 `scripts/mail-roundtrip.local.json`(권한 600)에, `--to`로 쓴 두 번째 계정의 것은 `scripts/mail-roundtrip.receiver.local.json`에 저장됩니다. 두 번째 계정에는 메일 읽기 권한만 묻습니다.

클라이언트 JSON과 토큰 파일, Google이 붙이는 기본 이름(`client_secret_*.json`)은 `.gitignore`에 들어 있습니다. 게시 상태가 "테스트"인 앱의 refresh token은 7일 뒤 만료됩니다. 그러면 스크립트가 알아서 토큰 파일을 지우고 다시 동의를 받습니다. 권한은 [Google 계정의 서드파티 액세스](https://myaccount.google.com/permissions)에서 언제든 거둘 수 있습니다.

## 실행

```bash
node scripts/mail-roundtrip.mjs --send
```

```bash
node scripts/mail-roundtrip.mjs --send --to 다른주소@gmail.com
```

- 기본으로 보내는 ZIP은 Mac식 이름(NFD 한글, 금지 문자, 예약 이름, 폴더)을 사이트와 같은 코드로 정리해 만든 것입니다. 사이트에서 실제로 받은 ZIP을 보내려면 `--zip ~/Downloads/fixed-files.zip`. 보내기 전에 ZIP 검사기를 통과하지 못하면 보내지 않습니다.
- 메일을 보내기 전에 토큰·권한·계정을 모두 확인하므로, 설정이 잘못되면 메일이 나가기 전에 멈춥니다. 도착을 기다리는 시간은 `--timeout 초`(기본 90).
- 결과는 `results/mail-roundtrip/<시각>.json`에 저장됩니다(메일 주소는 저장하지 않고, `--zip`은 파일 이름만 남김). `results/` 폴더는 `.gitignore`에 들어 있습니다. 검사가 모두 통과하면 종료 코드 0, 하나라도 실패하면 1, 실행 오류는 2입니다.
- `--update-table`을 붙이면 `/mail-test/` 표의 "Gmail API" 줄 중 같은 계정/다른 계정에 맞는 줄(스크립트 줄이 없으면 "Gmail API (연동 앱)"처럼 다른 방법으로 보낸 줄을 "Gmail API (스크립트)"로 바꿔 씀)([site/data/mail-test.json](../site/data/mail-test.json))과 그 페이지의 날짜를 결과로 바꿉니다. 다시 빌드하면 반영됩니다.
- 보낸 테스트 메일은 받은편지함에 `[hff-roundtrip]` 제목으로 남습니다. 필요 없으면 직접 지우세요.

이 스크립트는 Gmail이 첨부 이름과 내용을 어떻게 다루는지를 확인합니다. Chrome·Safari 웹 화면에서 직접 첨부하는 경로(Chrome에서 이름이 다시 바뀌는 것으로 보이는 문제)는 API로는 재현되지 않으므로, 브라우저 줄은 사람이 직접 확인해 표에 적습니다([manual-checks.md](manual-checks.md)).
