import useStore from '../store';

// 비고 칸에 무엇을 찍을지 고르는 체크박스.
//  · 새 명세서 작성: 앱의 기본 설정(value 없이) — 저장할 때 그 명세서에 고정된다.
//  · 저장된 내역: 그 명세서에 고정된 설정(value/onChange) — 바꾸면 '변경사항 저장'으로 남는다.
function PrintOptions({ value, onChange, label = '출력할 비고' }) {
  const storeOptions = useStore((s) => s.printOptions);
  const setStoreOptions = useStore((s) => s.setPrintOptions);
  const printOptions = value || storeOptions;
  const setPrintOptions = onChange || setStoreOptions;
  const { showNote = true, showDailySum = true } = printOptions || {};

  return (
    <div style={{
      display: 'flex', gap: '0.25rem 1rem', flexWrap: 'wrap', alignItems: 'center',
      fontSize: '0.8125rem', color: '#334155',
    }}>
      <span style={{ fontWeight: 600 }}>{label}</span>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer' }}>
        <input type="checkbox" checked={showDailySum} onChange={(e) => setPrintOptions({ showDailySum: e.target.checked })} />
        일별 합계 (그날 마지막 줄, 끝자리 0 뺀 값)
      </label>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer' }}>
        <input type="checkbox" checked={showNote} onChange={(e) => setPrintOptions({ showNote: e.target.checked })} />
        품목 비고 메모
      </label>
    </div>
  );
}

export default PrintOptions;
