import { useEffect, useState } from 'react';
import { onSaved } from '../lib/saveToast';

// 저장하면 화면 가운데에 저장 결과를 잠깐 띄운다(lib/saveFeedback.announceSave가 부름).
//   · 저장소에 다 쓰일 때까지: 도는 원 + '저장하는 중…'
//   · 쓰였으면: 체크 표시가 그려지며 '저장되었습니다' / 못 썼으면: 빨간 X와 이유(누를 때까지 남음)
//   · 그 아래 엑셀: '엑셀에 쓰는 중…' → '엑셀에도 저장됨 (시각)' 또는 노란 경고(저장 안 된 이유)
// 확인이 다 끝난 뒤에 잠시 보이다가 사라진다. 누르면 바로 닫힌다.
const OK_MS = 1800;
const WARN_MS = 7000;

export default function SaveToast() {
  const [toast, setToast] = useState(null);
  const [db, setDb] = useState('pending');      // 'pending' | 'ok' | { error }
  const [excel, setExcel] = useState(null);     // null(확인 안 함) | 'pending' | { level, text }

  useEffect(() => onSaved((t) => {
    setToast(t);
    setDb(t.db ? 'pending' : 'ok');
    setExcel(t.excel ? 'pending' : null);
  }), []);

  // 확인 과정을 따라간다(다른 저장이 새로 오면 앞의 결과는 버린다).
  useEffect(() => {
    if (!toast) return undefined;
    let alive = true;
    toast.db?.then(() => alive && setDb('ok'), (err) => alive && setDb({ error: err?.message || String(err) }));
    toast.excel?.then((r) => alive && setExcel(r), () => alive && setExcel(null));
    return () => { alive = false; };
  }, [toast]);

  const dbFailed = db !== 'pending' && db !== 'ok';
  const settled = db !== 'pending' && excel !== 'pending';
  const warn = excel && excel !== 'pending' && excel.level === 'warn';

  useEffect(() => {
    if (!toast || !settled || dbFailed) return undefined;   // 실패는 누를 때까지 남긴다
    const timer = setTimeout(() => setToast(null), warn ? WARN_MS : OK_MS + Math.min(2000, (toast.detail || '').length * 25));
    return () => clearTimeout(timer);
  }, [toast, settled, dbFailed, warn]);

  if (!toast) return null;
  return (
    <div className="save-toast" role="status" aria-live="polite">
      <div className={`save-toast__card${dbFailed ? ' save-toast__card--error' : ''}`} key={toast.id} onClick={() => setToast(null)}
        title="누르면 닫힙니다">
        {db === 'pending' ? (
          <>
            <div className="save-toast__spinner" aria-hidden="true" />
            <div className="save-toast__message">저장하는 중…</div>
          </>
        ) : dbFailed ? (
          <>
            <svg className="save-toast__icon save-toast__icon--error" viewBox="0 0 52 52" aria-hidden="true">
              <circle className="save-toast__circle" cx="26" cy="26" r="24" fill="none" />
              <path className="save-toast__check" fill="none" d="M18 18 L34 34 M34 18 L18 34" />
            </svg>
            <div className="save-toast__message">저장하지 못했습니다</div>
            <div className="save-toast__detail">
              브라우저 저장소에 쓰지 못했습니다: {db.error}<br />
              창을 닫기 전에 '백업·가져오기'에서 백업 파일을 내려받아 두세요.
            </div>
          </>
        ) : (
          <>
            <svg className="save-toast__icon" viewBox="0 0 52 52" aria-hidden="true">
              <circle className="save-toast__circle" cx="26" cy="26" r="24" fill="none" />
              <path className="save-toast__check" fill="none" d="M14 27 l8 8 l16 -17" />
            </svg>
            <div className="save-toast__message">{toast.message}</div>
            {toast.detail && <div className="save-toast__detail">{toast.detail}</div>}
          </>
        )}
        {!dbFailed && excel && (
          <div className={`save-toast__excel save-toast__excel--${excel === 'pending' ? 'pending' : excel.level}`}>
            {excel === 'pending'
              ? (db === 'pending' ? '엑셀 저장은 저장이 끝난 뒤에 합니다' : <><span className="save-toast__mini-spinner" aria-hidden="true" /> 엑셀에 쓰는 중…</>)
              : (excel.level === 'ok' ? `✓ ${excel.text}` : `⚠ ${excel.text}`)}
          </div>
        )}
      </div>
    </div>
  );
}
