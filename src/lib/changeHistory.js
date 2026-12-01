// 휴지통·변경 기록에서 명세서를 되살리기.
//
// 변경 기록과 휴지통은 store.persistChanges가 자동으로 쌓는다(lib/transactionDb.js v3). 여기서는 그것을 읽어
// 화면에 보이고, 고른 것을 다시 저장된 내역에 넣는다. 되살려도 지금 있는 명세서는 절대 바꾸지 않는다:
//   · 휴지통: 같은 id의 명세서가 지금 없으면 원래 id 그대로 되돌린다. 있으면(그 뒤 다시 저장된 경우) 사본으로 더한다.
//   · 변경 기록의 '이전 내용': 언제나 사본(새 id, 새 묶음)으로 더한다.
// 되살린 일 자체도 변경 기록에 '추가'로 남는다.
import useStore from '../store';
import {
  loadTrash, loadChangeLog, removeFromTrash, clearTrash, purgeExpiredTrash, purgeExpiredLog, TRASH_KEEP_DAYS,
} from './transactionDb';

export { loadTrash, loadChangeLog, TRASH_KEEP_DAYS };

const bumpHistory = () => useStore.setState((s) => ({ historySeq: (s.historySeq || 0) + 1 }));

// 휴지통 항목을 영구 삭제한다(되살릴 수 없음). 변경 기록은 그대로 남는다.
export async function deleteTrashForever(trashEntries) {
  await removeFromTrash(trashEntries.map((e) => e.trashId));
  bumpHistory();
  return trashEntries.length;
}

// 휴지통 비우기
export async function emptyTrash() {
  const n = await clearTrash();
  bumpHistory();
  return n;
}

// TRASH_KEEP_DAYS(90)일이 지난 휴지통 항목과 변경 기록 자동 삭제(앱을 열 때·변경 기록·휴지통 화면을 볼 때).
// 지운 게 있을 때만 화면을 새로 읽힌다.
export async function purgeOldHistory() {
  const [trash, log] = await Promise.all([purgeExpiredTrash(), purgeExpiredLog()]);
  if (trash || log) bumpHistory();
  return { trash, log };
}

// 휴지통 항목이 저절로 지워질 때까지 남은 날수(0이면 오늘 안에 지워짐)
export function daysLeftInTrash(deletedAt, now = Date.now()) {
  const t = Date.parse(deletedAt);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.ceil((t + TRASH_KEEP_DAYS * 86400000 - now) / 86400000));
}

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

// 어느 때의 명세서 상태(장들)를 새 명세서(사본)로 더한다. 지금 명세서는 그대로다.
// 첫 장 제목 끝에 '(복구 YY/MM/DD HH:MM)'을 붙여 목록에서 찾기 쉽게 한다.
export function restoreStateAsCopy(pages, at) {
  if (!pages.length) return null;
  const groupId = newId();
  const mark = `(복구 ${formatAt(at)})`;
  // 사본은 '따로 저장'과 같다: 장 번호(pageLabel)는 남기지 않고, 장 순서는 사본 안에서 새로 매긴다.
  const now = Date.now();
  const copies = pages.map((tx, i) => ({
    ...tx,
    id: i === 0 ? groupId : newId(),
    groupId,
    page: i + 1,
    pageLabel: '',
    createdAt: now,
    title: i === 0 ? `${tx.title || ''} ${mark}`.trim() : tx.title,
    restoredCopyOf: String(tx.id),
  }));
  useStore.setState((s) => ({ transactions: [...s.transactions, ...copies] }));
  return { groupId, ids: copies.map((c) => c.id) };
}

// 명세서(묶음)를 어느 때의 상태로 되돌린다. 지금 그 묶음의 장들을 빼고 그때의 장들을 원래 번호 그대로 넣는다.
// 지금 내용은 사라지지 않는다 — 바뀐 장은 변경 기록에, 빠지는 장은 휴지통에 자동으로 남는다(store.persistChanges).
export function revertGroupTo(groupKey, pages) {
  const ids = new Set(pages.map((t) => String(t.id)));
  useStore.setState((s) => ({
    transactions: [
      ...s.transactions.filter((t) => String(t.groupId || t.id) !== groupKey && !ids.has(String(t.id))),
      ...pages,
    ],
  }));
  return pages.length;
}

// 장 하나만 어느 때의 상태로 되돌린다. 그 장(같은 id)이 지금 있으면 그것만 바꾸고, 없으면(지워졌으면) 원래 묶음·
// 장 순서 그대로 다시 넣는다. 같은 묶음의 다른 장은 건드리지 않는다. 지금 내용은 변경 기록에 남는다.
export function revertPageTo(tx) {
  useStore.setState((s) => ({
    transactions: [...s.transactions.filter((t) => String(t.id) !== String(tx.id)), tx],
  }));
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
