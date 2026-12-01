// 휴지통·변경 기록에서 명세서를 되살리기.
//
// 변경 기록과 휴지통은 store.persistChanges가 자동으로 쌓는다(lib/transactionDb.js v3). 여기서는 그것을 읽어
// 화면에 보이고, 고른 것을 다시 저장된 내역에 넣는다. 되살려도 지금 있는 명세서는 절대 바꾸지 않는다:
//   · 휴지통: 같은 id의 명세서가 지금 없으면 원래 id 그대로 되돌린다. 있으면(그 뒤 다시 저장된 경우) 사본으로 더한다.
//   · 변경 기록의 '이전 내용': 언제나 사본(새 id, 새 묶음)으로 더한다.
// 되살린 일 자체도 변경 기록에 '추가'로 남는다.
import useStore from '../store';
import { loadTrash, loadChangeLog, removeFromTrash } from './transactionDb';

export { loadTrash, loadChangeLog };

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// 지운 명세서들을 되살린다(trashEntries: 휴지통 항목들 — 보통 같은 묶음의 장들).
export async function restoreTrashEntries(trashEntries) {
  const current = useStore.getState().transactions;
  const ids = new Set(current.map((t) => String(t.id)));
  const groupCopies = new Map();   // 사본으로 들일 때 원래 묶음 열쇠 -> 새 묶음 열쇠
  const back = trashEntries.map(({ tx }) => {
    if (!ids.has(String(tx.id))) return tx;
    const oldGroup = String(tx.groupId || tx.id);
    if (!groupCopies.has(oldGroup)) groupCopies.set(oldGroup, newId());
    return { ...tx, id: newId(), groupId: groupCopies.get(oldGroup), restoredCopyOf: String(tx.id) };
  });
  useStore.setState({ transactions: [...current, ...back] });
  await removeFromTrash(trashEntries.map((e) => e.trashId));
  useStore.setState((s) => ({ historySeq: (s.historySeq || 0) + 1 }));
  return back.length;
}

// 변경 기록에 남은 '바뀌기 전 내용'을 사본으로 더한다.
export function restoreLogVersion(entry) {
  const tx = entry.before;
  if (!tx) return 0;
  const id = newId();
  const copy = { ...tx, id, groupId: id, page: 1, title: `${tx.title || ''} (이전 내용 ${entry.at.slice(0, 10)})`.trim(), restoredCopyOf: String(tx.id) };
  useStore.setState((s) => ({ transactions: [...s.transactions, copy] }));
  return 1;
}

export const ACTION_LABEL = { add: '추가', change: '변경', delete: '삭제' };

// 'YYYY-MM-DDTHH:MM:SS…' -> 'YY/MM/DD HH:MM' (이 PC 시간대)
export function formatAt(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const p = (n) => String(n).padStart(2, '0');
  return `${String(d.getFullYear()).slice(2)}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
