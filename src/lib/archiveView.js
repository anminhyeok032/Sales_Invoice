// '변경 기록·휴지통' 화면에서 쓰는 계산.
//
// 변경 기록(log)은 장(record)마다 한 줄씩 쌓인다: { seq, at, action, id, groupId, page, …, before, after }.
// 한 번 저장할 때 여러 장이 같이 바뀌면 같은 때(at)·같은 묶음(groupId)으로 여러 줄이 생긴다. 화면에서는 이것을
// 하나의 '일'(event)로 묶어 보이고, 그 일이 있던 때 그 명세서(묶음 전체)가 어떤 상태였는지 다시 만들어 보여준다.

export const groupKeyOfEntry = (e) => String(e.groupId || e.id);
const groupKeyOfTx = (t) => String(t.groupId || t.id);
const byPage = (a, b) => (a.page || 1) - (b.page || 1);

// 같은 때·같은 묶음의 기록을 한 일로 묶는다. 최근 것이 앞.
// perPage: 장 단위로 보기 — 기록 한 줄(한 장)이 한 일이다. 그 일에는 pageId(그 장의 id)가 붙는다.
export function buildEvents(log, { perPage = false } = {}) {
  const map = new Map();
  (log || []).forEach((e) => {
    const k = perPage ? `p${e.seq}` : `${e.at}|${groupKeyOfEntry(e)}`;
    if (!map.has(k)) {
      map.set(k, { key: k, at: e.at, groupKey: groupKeyOfEntry(e), entries: [], ...(perPage ? { pageId: String(e.id) } : {}) });
    }
    map.get(k).entries.push(e);
  });
  const events = [...map.values()].map((ev) => {
    const entries = ev.entries.sort((a, b) => a.seq - b.seq);
    const actions = new Set(entries.map((e) => e.action));
    const action = actions.size === 1 ? entries[0].action : 'change';
    const first = [...entries].sort(byPage)[0];
    const supplyAfter = entries.reduce((a, e) => a + (e.action === 'delete' ? 0 : Number(e.supply) || 0), 0);
    const supplyBefore = entries.reduce((a, e) => a + (e.before ? sumSupply(e.before.items) : 0), 0);
    return {
      ...ev,
      entries,
      action,
      minSeq: entries[0].seq,
      maxSeq: entries[entries.length - 1].seq,
      companyName: first.companyName,
      date: first.date,
      title: entries.map((e) => e.title).find(Boolean) || '',
      pages: entries.length,
      // 장 단위로 볼 때 보이는 장 번호: 그 장에 쓴 번호, 없으면 묶음 안 순서
      pageNo: pageNoText(entries[0]),
      lines: entries.reduce((a, e) => a + (e.lines || 0), 0),   // 삭제는 지운 줄 수
      supply: action === 'delete' ? supplyBefore : supplyAfter,
      supplyBefore,
      names: entries.flatMap((e) => ((e.after || e.before)?.items || []).map((i) => i.name)).filter(Boolean),
    };
  });
  return events.sort((a, b) => b.maxSeq - a.maxSeq);
}

// 기록 한 줄의 장 번호 글자('3장'): 그 장에 직접 쓴 번호(pageLabel), 없으면 page
export function pageNoText(e) {
  const tx = e.after || e.before || {};
  const label = String(tx.pageLabel || '').trim();
  const total = Number(tx.pageCount) || 0;
  const no = label || e.page || tx.page || 1;
  return total > 1 ? `${no}/${total}장` : `${no}장`;
}

export const sumSupply = (items) => (items || []).reduce((a, i) => a + (Number(i.supply) || 0), 0);

// 묶음(groupKey)의 seq 시점 상태: 그때 있던 장들(장 순서대로). seq 이하의 마지막 기록이 그 장의 그때 모습이다.
// 그때보다 뒤의 기록만 있으면 첫 기록의 '바뀌기 전' 내용이, 기록이 전혀 없으면(기록이 생기기 전부터 그대로인 장)
// 지금 모습이 그때 모습이다.
export function stateAt(log, current, groupKey, seq) {
  const byId = new Map();
  (log || []).forEach((e) => {
    if (groupKeyOfEntry(e) !== groupKey && !(e.before && groupKeyOfTx(e.before) === groupKey)) return;
    if (!byId.has(e.id)) byId.set(e.id, []);
    byId.get(e.id).push(e);
  });
  (current || []).forEach((t) => {
    if (groupKeyOfTx(t) === groupKey && !byId.has(String(t.id))) byId.set(String(t.id), []);
  });
  const pages = [];
  byId.forEach((entries, id) => {
    const sorted = entries.sort((a, b) => a.seq - b.seq);
    const upTo = sorted.filter((e) => e.seq <= seq);
    let tx;
    if (upTo.length) tx = upTo[upTo.length - 1].after;
    else if (sorted.length) tx = sorted[0].before;
    else tx = (current || []).find((t) => String(t.id) === id);
    // 그 시점에 이 묶음에 속해 있던 장만
    if (tx && groupKeyOfTx(tx) === groupKey) pages.push(tx);
  });
  return pages.sort(byPage);
}

// 지금 그 묶음의 장들
export const currentPages = (current, groupKey) => (current || []).filter((t) => groupKeyOfTx(t) === groupKey).sort(byPage);

// 두 상태가 같은지(고정 값 snapshot은 빼고 본다)
const strip = (t) => { const c = { ...t }; delete c.snapshot; return c; };
export const sameState = (a, b) => a.length === b.length
  && JSON.stringify(a.map(strip)) === JSON.stringify(b.map(strip));

// 품목 줄 비교(최장 공통 부분열): [{ item, kind: 'same' | 'added' | 'removed' }]
const itemKey = (i) => JSON.stringify(['date', 'name', 'spec', 'qty', 'price', 'supply', 'tax', 'note', 'printNote']
  .map((k) => i?.[k] ?? ''));
export function diffItems(beforeItems = [], afterItems = []) {
  const a = beforeItems.map(itemKey);
  const b = afterItems.map(itemKey);
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { out.push({ item: afterItems[j], kind: 'same' }); i += 1; j += 1; }
    // 고친 줄은 빠진 줄(전)을 먼저, 더해진 줄(후)을 바로 아래에
    else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) { out.push({ item: beforeItems[i], kind: 'removed' }); i += 1; }
    else { out.push({ item: afterItems[j], kind: 'added' }); j += 1; }
  }
  return out;
}

// 장 머리 정보 중 바뀐 것: [{ label, before, after }]
const FIELD_LABELS = [['date', '작성일자'], ['companyName', '상호'], ['title', '제목'], ['receiverId', '공급받는자'], ['supplierId', '공급자']];
export function fieldChanges(before, after) {
  if (!before || !after) return [];
  return FIELD_LABELS
    .filter(([k]) => String(before[k] ?? '') !== String(after[k] ?? ''))
    .map(([k, label]) => ({ key: k, label, before: before[k] ?? '', after: after[k] ?? '' }));
}

// 검색: 상호·제목·작성일자·품목 이름
export function eventMatches(ev, text) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) return true;
  return [ev.companyName, ev.title, ev.date, ...ev.names].some((s) => String(s || '').toLowerCase().includes(q));
}
