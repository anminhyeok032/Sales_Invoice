// 명세서를 장(PRINT_ROWS_PER_PAGE줄) 단위로 나눠 저장하기.
//
// 한 번 저장할 때 12줄이 넘으면 장마다 따로 된 명세서(저장 기록)로 남긴다. 지금은 장마다 완전히 따로다:
// 저장된 내역에서 한 장을 열면 그 장만 열리고, 장 번호(pageLabel)로 몇 번째 장이었는지만 남는다.
// (예전에 저장한 것은 같은 명세서의 장들이 groupId로 묶여 있다 — 그대로 두고, 화면에서는 장마다 따로 다룬다)
//   { ...공통 칸(연도·월·거래처·작성일자·공급자…), id, groupId, page, title, items(12줄 이하) }
// title은 그 장에 직접 쓴 제목이다. 비어 있으면 1장 제목을 따라간다(effectiveTitle).
// date는 그 장의 작성일자(장마다 따로 고칠 수 있다 — 비워 두면 명세서의 작성일자).
// pageLabel은 그 장에 직접 쓴 장 번호(비어 있으면 묶음 안의 순서). '따로 저장'한 것은 장 번호를 남기지 않는다.
// pageCount는 저장할 때 그 명세서가 모두 몇 장이었는지('2/3장'의 3). 장마다 따로 저장돼도 그대로 남는다.
// createdAt은 처음 저장한 시각(ms). 다시 저장해도 그대로라 저장된 내역 목록의 '저장 순서'가 된다.
//
// groupId가 없는 예전 기록(기존 프로그램에서 가져온 것, 이 기능 전에 저장한 것)은 그 하나가 한 묶음이고,
// 묶음 열쇠는 자기 id다(groupKeyOf). 그런 기록을 다시 저장하면 그때 장으로 나뉘고, 1장이 원래 id를 이어 쓴다.
import { PRINT_ROWS_PER_PAGE } from './transactionItems';

export const groupKeyOf = (tx) => String(tx.groupId || tx.id);

// 같은 묶음의 장들(장 순서대로).
export function groupMembers(transactions, key) {
  return transactions
    .filter((t) => groupKeyOf(t) === key)
    .sort((a, b) => (a.page || 1) - (b.page || 1));
}

export function splitIntoPages(items) {
  const pages = [];
  for (let i = 0; i < items.length; i += PRINT_ROWS_PER_PAGE) pages.push(items.slice(i, i + PRINT_ROWS_PER_PAGE));
  return pages.length ? pages : [[]];
}

// n장의 제목: 그 장에 쓴 제목, 없으면 1장 제목.
export function effectiveTitle(titles, n) {
  return String(titles[n] || titles[0] || '').trim();
}

// 묶음 전체를 한 명세서처럼 보는 값(저장된 내역에서 묶음 줄을 눌렀을 때). id는 'group:<열쇠>'.
export const GROUP_VIEW_PREFIX = 'group:';
export function buildGroupView(members) {
  const first = members[0];
  return {
    ...first,
    id: `${GROUP_VIEW_PREFIX}${groupKeyOf(first)}`,
    groupView: groupKeyOf(first),
    items: members.flatMap((m) => m.items || []),
    pageTitles: members.map((m) => m.title || ''),
    // 1장과 같은 날짜는 비워 둔다(= 명세서 작성일자를 따라감)
    pageDates: members.map((m) => (m.date && m.date !== first.date ? m.date : '')),
    pageLabels: members.map((m) => String(m.pageLabel || '')),
  };
}

// 장 하나를 연 화면에서 쓰는 장별 값들(묶음 보기면 buildGroupView가 만든 것, 기록 하나면 그 기록의 값).
export function pageFieldsOf(tx) {
  if (!tx) return { titles: [], dates: [], labels: [] };
  return {
    titles: tx.pageTitles ?? [tx.title || ''],
    dates: tx.pageDates ?? [''],
    labels: tx.pageLabels ?? [String(tx.pageLabel || '')],
  };
}

// n번째 장(0부터)의 작성일자: 그 장에 쓴 날짜, 없으면 명세서 작성일자.
export const effectiveDate = (dates, n, date) => String((dates || [])[n] || date || '').trim();

// 장 번호 표시: { no: '2', total: 3, text: '2/3장' }. 직접 쓴 번호(pageLabel)·저장할 때의 전체 장 수(pageCount)를
// 쓰고, 없으면(예전에 묶어 저장한 것) 묶음 안의 순서·묶음의 장 수. 번호가 없고 한 장뿐이면 null.
export function pageNoInfo(tx, members = [tx]) {
  if (!tx) return null;
  const inGroup = members.length > 1;
  const no = String(tx.pageLabel || '').trim() || (inGroup ? String(members.indexOf(tx) + 1) : '');
  const total = Number(tx.pageCount) || (inGroup ? members.length : 0);
  if (!no) return null;
  return { no, total, text: total > 1 ? `${no}/${total}장` : `${no}장` };
}

// 저장된 내역 목록의 '저장 순서' 값: 처음 저장한 시각. 이 기능 전에 저장한 기록은 id 앞의 시각
// (새 id는 'Date.now()-…'), 그것도 없으면 발행 정보를 고정한 시각.
export function createdOrder(tx) {
  if (tx.createdAt) return Number(tx.createdAt) || 0;
  const m = String(tx.id || '').match(/^(\d{13})(?:-|$)/);
  if (m) return Number(m[1]);
  const at = Date.parse(tx.snapshot?.at || '');
  return Number.isFinite(at) ? at : 0;
}

const pick = (statement) => {
  const base = { ...statement };
  delete base.id;
  delete base.items;
  delete base.pageTitles;
  delete base.pageDates;
  delete base.pageLabels;
  delete base.pageLabel;
  delete base.pageTotal;
  delete base.createdAt;
  delete base.groupView;
  delete base.title;
  delete base.page;
  delete base.pageCount;
  return base;
};

// 저장할 내용을 장 기록들로 바꾼다. 실제로 바꾸는 것은 store.saveStatementPages가 한다.
//   statement: 공통 칸 + items(이번에 저장할 줄 전부) + pageTitles(장마다 쓴 제목)
//              + pageDates(장마다 쓴 작성일자) + pageLabels(장마다 쓴 장 번호)
//   target:
//     { kind: 'new' }              — 언제나 새 명세서(새 묶음). 이미 저장된 명세서는 절대 건드리지 않는다.
//                                    (예전에는 연도·월·거래처가 같은 명세서를 찾아 갈아 끼웠는데, 같은 거래처의
//                                    다음 명세서를 쓰고 저장하면 앞 명세서가 지워졌다)
//     { kind: 'group', key }       — 그 묶음 전체를 갈아 끼운다(묶음을 열어 고친 경우, 예전 기록 하나 포함)
//     { kind: 'page', id }         — 묶음 안의 한 장만 갈아 끼운다(그 장이 12줄을 넘으면 그 자리에 장이 늘어난다)
//     { kind: 'single', id }       — 저장된 명세서(장) 하나만 갈아 끼운다. 넘친 줄은 따로 된 새 명세서로(장 번호 이어서)
//     { kind: 'copy' }             — 언제나 새 명세서(사본, '따로 저장'). 장 번호(pageLabels)는 남기지 않는다.
//   ※ 'new'와 'copy'는 장마다 따로 된 명세서로 저장한다(묶지 않음). 'group'·'page'는 예전 묶음용으로 남겨 둔 것.
//                                    viewKey를 'copy:<묶음 id>'로 둬서 나중의 'new' 저장이
//                                    (같은 달·거래처라는 이유로) 이 사본을 짝지어 덮어쓰지 않게 한다
//   newId: 새 id를 만드는 함수
// 반환: { pages: 저장할 기록들(장 순서), removeIds: 지울 기록 id들, savedIds: 이번에 내용이 바뀐 장들의 id }
export function planStatementSave(transactions, statement, target, newId, now = Date.now()) {
  const base = pick(statement);
  const titles = statement.pageTitles || [];
  const dates = statement.pageDates || [];
  const labels = target.kind === 'copy' ? [] : (statement.pageLabels || []);
  const chunks = splitIntoPages(statement.items || []);
  const pageExtra = (i, old) => ({
    title: titles[i] || '',
    date: effectiveDate(dates, i, base.date),
    pageLabel: String(labels[i] || '').trim(),
    createdAt: old?.createdAt || now,
  });

  // 새로 저장('new')·따로 저장('copy')은 장마다 따로 된 명세서다(묶지 않는다). 장마다 제목·작성일자를 그대로
  // 박아 두고(비워 둔 장은 1장 제목·명세서 작성일자), 장 번호는 'new'면 직접 쓴 번호 또는 순서(여러 장일 때),
  // 'copy'면 남기지 않는다. 한 번에 저장한 장들은 createdAt이 같다(목록에서 장 번호 순으로 붙어 보인다).
  if (target.kind === 'new' || target.kind === 'copy') {
    const pages = chunks.map((items, i) => {
      const id = newId();
      const label = target.kind === 'copy' ? '' : String(labels[i] || '').trim() || (chunks.length > 1 ? String(i + 1) : '');
      // 전체 장 수: 장 하나만 저장할 때는 화면의 전체 장 수(statement.pageTotal), 아니면 이번에 저장하는 장 수
      const total = label ? (Number(statement.pageTotal) || chunks.length) : 0;
      return {
        ...base,
        ...(target.kind === 'copy' ? { viewKey: `copy:${id}` } : {}),
        id, groupId: id, page: 1, items,
        title: effectiveTitle(titles, i),
        date: effectiveDate(dates, i, base.date),
        pageLabel: label,
        pageCount: total > 1 ? total : 0,
        createdAt: now,
      };
    });
    return { pages, removeIds: [], savedIds: pages.map((p) => p.id) };
  }

  // 'single': 저장된 명세서(장) 하나를 고쳐 저장. 그 기록만 갈아 끼우고, 12줄을 넘으면 넘친 줄은 바로 다음
  // 장 번호를 단 따로 된 새 명세서가 된다. 같은 묶음의 다른 장(예전에 묶어 저장한 것)은 건드리지 않는다.
  if (target.kind === 'single') {
    const rec = transactions.find((t) => t.id === target.id);
    if (!rec) return planStatementSave(transactions, statement, { kind: 'new' }, newId, now);
    const ownLabel = String(labels[0] ?? rec.pageLabel ?? '').trim();
    // 몇 장 중 몇 번째였는지 유지: 저장해 둔 전체 장 수, 없으면(예전 묶음) 묶음의 장 수.
    // 넘쳐서 장이 늘면 늘어난 장 번호까지로 본다(다른 장의 기록은 건드리지 않는다).
    const members = groupMembers(transactions, groupKeyOf(rec));
    // 새 명세서 작성에서 덮어쓸 때는 지금 화면의 전체 장 수(statement.pageTotal)로 바꾼다.
    const oldTotal = Number(statement.pageTotal) || Number(rec.pageCount) || (members.length > 1 ? members.length : 0);
    const firstNo = Number(ownLabel || (members.length > 1 ? members.indexOf(rec) + 1 : rec.page || 1)) || 1;
    const total = chunks.length > 1 ? Math.max(oldTotal, firstNo + chunks.length - 1) : oldTotal;
    const nextLabel = (i) => {
      if (String(labels[i] || '').trim()) return String(labels[i]).trim();
      return String(firstNo + i);
    };
    const pages = chunks.map((items, i) => {
      if (i === 0) {
        return {
          ...rec, ...base, id: rec.id, groupId: rec.groupId || rec.id, page: rec.page || 1, items,
          title: titles[0] || '', date: effectiveDate(dates, 0, base.date),
          pageLabel: ownLabel || (chunks.length > 1 ? String(firstNo) : ''),
          pageCount: total > 1 ? total : 0,
          createdAt: rec.createdAt || now,
        };
      }
      const id = newId();
      return {
        ...base, id, groupId: id, page: 1, items,
        title: effectiveTitle(titles, i) || String(titles[0] || rec.title || '').trim(),
        date: effectiveDate(dates, i, base.date),
        pageLabel: nextLabel(i),
        pageCount: total > 1 ? total : 0,
        createdAt: rec.createdAt || now,
      };
    });
    return { pages, removeIds: [], savedIds: pages.map((p) => p.id) };
  }

  let key = null;
  if (target.kind === 'group') key = target.key;

  if (target.kind === 'page') {
    const page = transactions.find((t) => t.id === target.id);
    if (!page) return planStatementSave(transactions, statement, { kind: 'new' }, newId);
    const groupId = groupKeyOf(page);
    const members = groupMembers(transactions, groupId);
    const at = members.findIndex((m) => m.id === page.id);
    const edited = chunks.map((items, i) => ({
      ...page, ...base, id: i === 0 ? page.id : newId(), groupId, items,
      ...pageExtra(i, page),
    }));
    const all = [...members.slice(0, at), ...edited, ...members.slice(at + 1)]
      .map((t, i) => ({ ...t, page: i + 1 }));
    return { pages: all, removeIds: [], savedIds: edited.map((p) => p.id) };
  }

  const members = key ? groupMembers(transactions, key) : [];
  const groupId = key || newId();
  if (target.kind === 'copy') base.viewKey = `copy:${groupId}`;
  const pages = chunks.map((items, i) => ({
    ...base,
    id: members[i]?.id || (i === 0 && !key ? groupId : newId()),
    groupId,
    page: i + 1,
    items,
    ...pageExtra(i, members[i] || members[0]),
  }));
  return {
    pages,
    removeIds: members.slice(chunks.length).map((m) => m.id),
    savedIds: pages.map((p) => p.id),
  };
}
