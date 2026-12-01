import { useExcelBackupStatus } from '../lib/transactionExcelSync';
import { excelProblem } from '../lib/saveFeedback';

// 저장 단추 가까이에 엑셀 파일 연결 상태를 한 줄로 보인다. 저장해도 엑셀에 들어가지 않는 상태면(연결 안 됨,
// 허락 꺼짐, 파일이 열려 있어 못 씀, 줄어듦 보호로 멈춤) 노란 경고로 이유를 알린다.
export default function ExcelStatusNote() {
  const st = useExcelBackupStatus();
  const problem = excelProblem(st);
  if (problem) return <div className="excel-note excel-note--warn">⚠ {problem}</div>;
  return (
    <div className="excel-note excel-note--ok">
      ✓ 엑셀 연결됨: {st.fileName}
      {st.busy ? ' — 쓰는 중…' : st.savedAt ? ` — 마지막 저장 ${st.savedAt}` : ''}
    </div>
  );
}
