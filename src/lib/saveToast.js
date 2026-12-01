// 저장 완료 표시(components/SaveToast.jsx)를 어디서든 띄운다: showSaved('저장되었습니다', '자세한 설명')
const listeners = new Set();
let seq = 0;

// track: { db, excel } — db: 저장소에 다 쓰이면 풀리는 Promise(실패면 reject), excel: { level, text }로 풀리는 Promise.
// 보통은 lib/saveFeedback의 announceSave를 쓴다(확인 과정까지 붙여서 부름).
export function showSaved(message = '저장되었습니다', detail = '', track = {}) {
  seq += 1;
  const toast = { id: seq, message, detail, db: track.db || null, excel: track.excel || null };
  listeners.forEach((fn) => fn(toast));
}

export function onSaved(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
