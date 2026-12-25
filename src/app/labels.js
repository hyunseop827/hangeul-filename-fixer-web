// The Korean wording of the result table: why a name changed, warnings, and why an entry was left out.
import { maxFolderDepth } from "../lib/plan.js";

/** @param {number} bytes */
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const encodingNames = {
  utf8: "UTF-8(표시 없음)",
  cp949: "CP949",
  cp437: "CP437",
  "unicode-path": "유니코드 경로 필드"
};

/** @param {import("../lib/plan.js").RowReason} reason */
export function reasonLabel(reason) {
  switch (reason.code) {
    case "jamo":
      return `자소 분리 ${reason.count}글자`;
    case "nfc":
      return "유니코드 정규화";
    case "forbidden":
      return `금지 문자 ${reason.count}개 → _`;
    case "leading-space":
      return "앞 공백 제거";
    case "trailing":
      return "끝 마침표·공백 제거";
    case "empty":
      return "빈 이름 → 파일";
    case "reserved":
      return "예약 이름 → 앞에 _";
    case "collision":
      return `이름 충돌 → (${reason.number})`;
    case "encoding":
      return `ZIP 이름 ${encodingNames[reason.from] ?? reason.from} → UTF-8`;
    case "repaired":
      return "깨진 이름 복원";
    case "invalid-unicode":
      return "잘못된 문자 → \ufffd";
    default:
      return "";
  }
}

/** @param {import("../lib/plan.js").RowReason} reason */
export function reasonHelp(reason) {
  switch (reason.code) {
    case "jamo":
      return "Mac은 한글을 자음·모음으로 나눠 저장해서 Windows에서 ㅎㅏㄴㄱㅡㄹ처럼 보일 수 있습니다. 한 글자로 합쳤습니다.";
    case "nfc":
      return "같은 글자를 Windows가 쓰는 한 가지 방식으로 맞췄습니다.";
    case "forbidden":
      return 'Windows 파일명에 쓸 수 없는 \\ / : * ? " < > | 와 제어 문자를 _로 바꿨습니다.';
    case "leading-space":
      return "이름 앞의 공백을 지웠습니다. 앞 공백은 눈에 잘 보이지 않아 같은 이름처럼 보이는 파일을 만들기 쉽습니다.";
    case "trailing":
      return "Windows는 이름 끝의 마침표와 공백을 지우거나 거부합니다.";
    case "empty":
      return "정리하고 나니 이름이 비어서 '파일'로 지었습니다.";
    case "reserved":
      return "CON, PRN, AUX, NUL, COM1–9, LPT1–9 등은 Windows가 장치 이름으로 씁니다.";
    case "collision":
      return "정리한 뒤 같은 폴더에 같은 이름(대소문자 무시)이 생겨 번호를 붙였습니다.";
    case "encoding":
      return "넣은 ZIP 안의 이름을 UTF-8 표시가 있는 이름으로 다시 썼습니다. 모양은 같아도 구형 Windows에서 보이는 결과가 달라집니다.";
    case "repaired":
      return "한 번 깨졌던 이름(다른 인코딩으로 잘못 읽힌 이름)을 원래 한글로 되돌렸습니다.";
    case "invalid-unicode":
      return "UTF-8로 쓸 수 없는 문자가 있어 바꿨습니다.";
    default:
      return "";
  }
}

/** @param {import("../lib/plan.js").RowWarning} warning */
export function warningLabel(warning) {
  switch (warning.code) {
    case "path-long":
      return `경로가 김 (${warning.length}자)`;
    case "name-long":
      return `이름이 김 (${warning.length}자)`;
    case "cp949-replaced":
      return `CP949 ZIP에서는 ${warning.characters.join(" ")} → _`;
    case "cp949-collision":
      return `CP949 ZIP에서는 (${warning.number})`;
    default:
      return "";
  }
}

/** @param {import("../lib/plan.js").RowWarning} warning */
export function warningHelp(warning) {
  switch (warning.code) {
    case "path-long":
      return "압축을 푸는 폴더 경로까지 합쳐 260자를 넘으면 Windows 탐색기가 풀지 못할 수 있습니다. 이름은 그대로 두었습니다.";
    case "name-long":
      return "Windows는 이름 하나에 255자까지만 허용합니다. 이름은 그대로 두었습니다.";
    case "cp949-replaced":
      return "구형 Windows용(CP949) ZIP에는 이 문자를 쓸 수 없어 _로 바꿨습니다. 기본 ZIP에는 그대로 들어갑니다.";
    case "cp949-collision":
      return "구형 Windows용(CP949) ZIP에서만 이름이 겹쳐 번호를 붙였습니다.";
    default:
      return "";
  }
}

/** @param {import("../lib/plan.js").Exclusion} exclusion */
export function exclusionLabel(exclusion) {
  switch (exclusion.code) {
    case "mac-metadata":
      return exclusion.hidden > 0 ? `제외: macOS 전용 파일 (안의 ${exclusion.hidden}개 포함)` : "제외: macOS 전용 파일";
    case "symlink":
      return "제외: 바로 가기(심볼릭 링크)";
    case "encrypted":
      return "제외: 암호가 걸린 파일";
    case "corrupt":
      return "제외: 손상된 항목";
    case "too-deep":
      return "제외: 폴더가 너무 깊음";
    case "too-long":
      return "제외: 이름이 너무 김";
    default:
      return "제외";
  }
}

/** @param {import("../lib/plan.js").Exclusion} exclusion */
export function exclusionHelp(exclusion) {
  switch (exclusion.code) {
    case "mac-metadata":
      return "Finder나 macOS가 만든 숨김 파일(.DS_Store, ._ 파일, __MACOSX 등)이라 Windows에서는 쓸모가 없어 뺐습니다.";
    case "symlink":
      return "다른 파일을 가리키는 링크라 Windows에서는 열 수 없어 뺐습니다.";
    case "encrypted":
      return "암호가 걸린 ZIP 항목은 다시 담을 수 없어 뺐습니다. 압축을 풀어 파일로 넣어 주세요.";
    case "corrupt":
      return "ZIP 안의 이 항목을 읽을 수 없었습니다.";
    case "too-deep":
      return `폴더가 ${maxFolderDepth}단계보다 깊어 안에 든 것까지 모두 뺐습니다. Windows 탐색기도 이렇게 깊은 경로는 풀지 못합니다.`;
    case "too-long":
      return "ZIP에 담을 수 있는 이름 길이를 넘었습니다.";
    default:
      return "";
  }
}
