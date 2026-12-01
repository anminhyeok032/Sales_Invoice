// 저장 버튼을 누른 뒤 "정말 저장됐는지"를 확인해 저장 완료 표시(SaveToast)에 알린다.
//
//   1) 브라우저 저장소(IndexedDB)에 실제로 다 쓰였는지 기다린다(store.flushTransactions). 실패면 빨간 표시.
//   2) 그다음 연결된 엑셀 파일에 바로 쓴다(평소의 5초 모아 쓰기를 기다리지 않음). 쓰기가 끝난 뒤 상태를 보고
//      '엑셀에도 저장됨 (시각)' 또는 저장되지 않은 이유(연결 안 됨 / 허락 꺼짐 / 파일이 열려 있음 / 줄어듦 보호)를 알린다.
import { flushTransactions } from '../store';
import { getExcelStatus, writeExcelNow } from './transactionExcelSync';
import { showSaved } from './saveToast';

// 엑셀에 저장될 수 없는 상태면 그 이유. 저장될 수 있으면 null.
export function excelProblem(st) {
  if (!st) return null;
  switch (st.state) {
    case 'unsupported':
      return '이 브라우저는 엑셀 연결을 지원하지 않아 엑셀 파일에는 저장되지 않았습니다(Chrome 또는 Edge에서 여세요).';
    case 'disconnected':
      return '엑셀 파일이 연결되어 있지 않아 엑셀에는 저장되지 않았습니다. \'저장된 내역 조회\'에서 엑셀을 연결하세요.';
    case 'needs-permission':
      return '엑셀 파일에 쓰는 허락이 꺼져 있어 엑셀에는 아직 저장되지 않았습니다. \'저장된 내역 조회\'의 엑셀 연결 줄에서 다시 켜세요.';
    case 'checking':
      return '엑셀 연결을 아직 확인하는 중이라 엑셀에는 아직 저장되지 않았습니다. 잠시 뒤 저절로 저장됩니다.';
    default:
      break;
  }
  if (st.blocked) return st.error || '명세서 수가 크게 줄어 엑셀 파일을 덮어쓰지 않았습니다(\'저장된 내역 조회\'에서 확인).';
  if (st.error) return st.error;
  return null;
}

// 엑셀에 바로 쓰고 결과를 돌려준다: { level: 'ok' | 'warn', text }
export async function saveToExcelNow() {
  const before = getExcelStatus();
  const problem = excelProblem(before);
  // 연결은 돼 있는데 지난번 쓰기가 실패한 상태(파일이 열려 있음 등)면 지금 다시 써 본다.
  if (problem && !(before.state === 'connected' && !before.blocked)) return { level: 'warn', text: problem };
  await writeExcelNow();
  const after = getExcelStatus();
  const afterProblem = excelProblem(after);
  if (afterProblem) return { level: 'warn', text: afterProblem };
  return { level: 'ok', text: `엑셀에도 저장됨 — ${after.fileName || '연결된 파일'} (${after.savedAt})` };
}

// 저장 직후 부른다. 화면 가운데 표시가 '저장하는 중…' → 확인되면 체크(또는 실패 표시), 그 아래 엑셀 결과.
export function announceSave(message = '저장되었습니다', detail = '') {
  const db = flushTransactions();
  const excel = db.then(() => saveToExcelNow().catch((err) => ({ level: 'warn', text: `엑셀 저장 확인 실패: ${err.message}` })));
  showSaved(message, detail, { db, excel });
}
