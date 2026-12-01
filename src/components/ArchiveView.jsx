import { useEffect, useMemo, useState } from 'react';
import { RotateCcw, Copy, Search, Trash2, History as HistoryIcon, X } from 'lucide-react';
import useStore from '../store';
import {
  loadTrash, loadChangeLog, restoreTrashEntries, restoreStateAsCopy, revertGroupTo, revertPageTo, ACTION_LABEL, formatAt,
  deleteTrashForever, emptyTrash, purgeOldHistory, daysLeftInTrash, TRASH_KEEP_DAYS,
} from '../lib/changeHistory';
import {
  buildEvents, stateAt, currentPages, sameState, diffItems, fieldChanges, eventMatches, sumSupply,
} from '../lib/archiveView';
import { announceSave } from '../lib/saveFeedback';

// '변경 기록·휴지통' 화면. 백업 파일·엑셀 파일에 같이 들어가는 변경 기록과 휴지통을 앱 안에서 본다.
//  · 변경 기록: 저장·수정·삭제한 일이 때별로 쌓인다. 하나를 고르면 그 때 그 명세서(여러 장이면 묶음 전체)가
//    어떤 상태였는지, 바뀌기 전은 어땠는지, 무엇이 바뀌었는지 보이고, 그 상태로 복구할 수 있다.
//  · 휴지통: 지운 명세서. 하나를 고르면 지운 내용과 그 명세서가 지금까지 거쳐 온 기록 전부가 보인다.
// 복구는 두 가지다: 사본으로 복구(지금 명세서는 그대로, 새 명세서로 더함) / 이 상태로 되돌리기(지금 명세서를 바꿈 —
// 지금 내용은 변경 기록·휴지통에 남는다).
// 장 단위: 목록을 '장 단위'로 보면 기록·휴지통이 장마다 한 줄이고, 고른 장 하나만 보고 복구·되살린다.
// '명세서 단위'로 볼 때도 자세히 보기의 장마다 '이 장만 …' 단추가 있다.

const won = (n) => Number(n || 0).toLocaleString();
const PAGE_SIZE = 200;
const localDay = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const pageCount = (r) => (Array.isArray(r.pages) ? r.pages.length : r.pages);
const inPeriod = (iso, from, to) => {
  const day = localDay(iso);
  return (!from || day >= from) && (!to || day <= to);
};

function useArchiveData() {
  const historySeq = useStore((s) => s.historySeq);
  const [data, setData] = useState({ log: null, trash: null });
  useEffect(() => {
    let alive = true;
    // 앱을 며칠씩 켜 둔 경우에도 보관 기간이 지난 휴지통 항목·변경 기록이 보이지 않게, 읽기 전에 한 번 지운다.
    purgeOldHistory().catch(() => 0)
      .then(() => Promise.all([loadChangeLog().catch(() => []), loadTrash().catch(() => [])]))
      .then(([log, trash]) => { if (alive) setData({ log, trash }); });
    return () => { alive = false; };
  }, [historySeq]);
  return data;
}

function ArchiveView() {
  const { log, trash } = useArchiveData();
  const [tab, setTab] = useState('log');
  const [query, setQuery] = useState('');
  const [action, setAction] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState(null);   // 고른 일(event.key) 또는 휴지통 묶음 key
  const [unit, setUnit] = useState('statement');      // 'statement' 명세서 단위 | 'page' 장 단위
  const perPage = unit === 'page';

  const events = useMemo(() => buildEvents(log || []), [log]);
  // 장 단위 목록에 쓰는 일들(기록 한 줄 = 한 장). 휴지통의 '이 장의 기록'에도 쓴다.
  const pageEvents = useMemo(() => buildEvents(log || [], { perPage: true }), [log]);
  const listEvents = perPage ? pageEvents : events;
  const trashGroups = useMemo(() => {
    const map = new Map();
    (trash || []).forEach((e) => {
      const k = perPage ? `t${e.trashId}` : `${e.deletedAt}|${e.tx.groupId || e.tx.id}`;
      if (!map.has(k)) map.set(k, { key: k, deletedAt: e.deletedAt, groupKey: String(e.tx.groupId || e.tx.id), entries: [] });
      map.get(k).entries.push(e);
    });
    return [...map.values()].map((g) => {
      const pages = g.entries.map((e) => e.tx).sort((a, b) => (a.page || 1) - (b.page || 1));
      const first = pages[0];
      const label = String(first.pageLabel || '').trim();
      return {
        ...g, pages,
        pageNo: perPage ? `${label || first.page || 1}장` : '',
        companyName: first.companyName || '', date: first.date || '',
        title: pages.map((p) => p.title).find(Boolean) || '',
        lines: pages.reduce((a, p) => a + (p.items || []).length, 0),
        supply: pages.reduce((a, p) => a + sumSupply(p.items), 0),
        names: pages.flatMap((p) => (p.items || []).map((i) => i.name)).filter(Boolean),
      };
    }).sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
  }, [trash, perPage]);

  const shownEvents = useMemo(() => listEvents.filter((ev) => (action === 'all' || ev.action === action)
    && inPeriod(ev.at, from, to) && eventMatches(ev, query)), [listEvents, action, from, to, query]);
  const shownTrash = useMemo(() => trashGroups.filter((g) => inPeriod(g.deletedAt, from, to) && eventMatches(g, query)),
    [trashGroups, from, to, query]);

  // 휴지통에서 체크한 줄들(줄 key). 탭·보기 단위를 바꾸면 비운다.
  const [checked, setChecked] = useState(() => new Set());
  const switchTab = (t) => { setTab(t); setSelected(null); setLimit(PAGE_SIZE); setChecked(new Set()); };
  const loading = log === null || trash === null;
  const list = tab === 'log' ? shownEvents : shownTrash;
  const selectedEvent = tab === 'log' ? listEvents.find((ev) => ev.key === selected) : null;
  const switchUnit = (u) => { setUnit(u); setSelected(null); setLimit(PAGE_SIZE); setChecked(new Set()); };

  // ---- 휴지통 영구 삭제 ----
  const checkedGroups = shownTrash.filter((g) => checked.has(g.key));
  const toggleCheck = (key) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const allShownChecked = shownTrash.length > 0 && shownTrash.every((g) => checked.has(g.key));
  const toggleAll = () => setChecked(allShownChecked ? new Set() : new Set(shownTrash.map((g) => g.key)));
  const deleteChecked = async () => {
    const entries = checkedGroups.flatMap((g) => g.entries);
    if (!entries.length) return;
    if (!window.confirm(`휴지통에서 고른 ${checkedGroups.length}건(${entries.length}장)을 영구 삭제합니다.\n`
      + '영구 삭제한 것은 휴지통에서 되살릴 수 없습니다. 계속할까요?')) return;
    const n = await deleteTrashForever(entries);
    setChecked(new Set());
    if (checkedGroups.some((g) => g.key === selected)) setSelected(null);
    announceSave('영구 삭제했습니다', `휴지통에서 ${n}장을 영구 삭제했습니다.`);
  };
  const emptyAll = async () => {
    const total = (trash || []).length;
    if (!total) return;
    if (!window.confirm(`휴지통을 비웁니다. 휴지통의 ${total}장이 모두 영구 삭제됩니다(검색·기간 조건과 상관없이 전부).\n`
      + '영구 삭제한 것은 휴지통에서 되살릴 수 없습니다. 계속할까요?')) return;
    const n = await emptyTrash();
    setChecked(new Set());
    setSelected(null);
    announceSave('휴지통을 비웠습니다', `${n}장을 영구 삭제했습니다.`);
  };
  const selectedTrash = tab === 'trash' ? trashGroups.find((g) => g.key === selected) : null;

  return (
    <div>
      <div className="header">
        <h1>변경 기록 · 휴지통</h1>
      </div>

      <div className="card">
        <div className="archive-tabs">
          <button className={`btn ${tab === 'log' ? 'btn-primary' : ''}`} onClick={() => switchTab('log')}>
            <HistoryIcon size={16} /> 변경 기록 <span className="archive-count">{listEvents.length.toLocaleString()}</span>
          </button>
          <button className={`btn ${tab === 'trash' ? 'btn-primary' : ''}`} onClick={() => switchTab('trash')}>
            <Trash2 size={16} /> 휴지통 <span className="archive-count">{trashGroups.length.toLocaleString()}</span>
          </button>
          <span className="archive-hint">
            {tab === 'log'
              ? `저장·수정·삭제한 일이 자동으로 쌓입니다(${TRASH_KEEP_DAYS}일이 지난 기록은 저절로 지워짐). 하나를 누르면 그 때의 명세서 상태를 보고 복구할 수 있습니다.`
              : '지운 명세서가 모입니다. 하나를 누르면 지운 내용과 그 명세서의 기록 전부를 보고 되살릴 수 있습니다.'}
          </span>
        </div>

        <div className="archive-filters">
          <label className="archive-search">
            <Search size={14} />
            <input className="input-field" placeholder="상호 · 제목 · 품목 · 작성일자" value={query}
              onChange={(e) => { setQuery(e.target.value); setLimit(PAGE_SIZE); }} />
          </label>
          {tab === 'log' && (
            <select className="input-field" value={action} onChange={(e) => { setAction(e.target.value); setLimit(PAGE_SIZE); }}>
              <option value="all">모든 동작</option>
              <option value="add">추가</option>
              <option value="change">변경</option>
              <option value="delete">삭제</option>
            </select>
          )}
          <span className="archive-period">
            {tab === 'log' ? '때' : '지운 때'}
            <input type="date" className="input-field" value={from} onChange={(e) => setFrom(e.target.value)} />
            ~
            <input type="date" className="input-field" value={to} onChange={(e) => setTo(e.target.value)} />
          </span>
          <span className="archive-unit" title="목록을 명세서(같이 저장된 장들)마다 한 줄로 볼지, 장마다 한 줄로 볼지">
            <button className={`btn ${!perPage ? 'btn-primary' : ''}`} onClick={() => switchUnit('statement')}>명세서 단위</button>
            <button className={`btn ${perPage ? 'btn-primary' : ''}`} onClick={() => switchUnit('page')}>장 단위</button>
          </span>
          {(query || action !== 'all' || from || to) && (
            <button className="btn" onClick={() => { setQuery(''); setAction('all'); setFrom(''); setTo(''); }}>
              <X size={14} /> 조건 지우기
            </button>
          )}
        </div>

        {tab === 'trash' && !loading && (
          <div className="archive-trash-bar">
            <button className="btn btn-danger-outline" onClick={deleteChecked} disabled={!checkedGroups.length}
              title="체크한 항목을 휴지통에서 영구 삭제합니다">
              <Trash2 size={14} /> 고른 {checkedGroups.length}건 영구 삭제
            </button>
            <button className="btn btn-danger-outline" onClick={emptyAll} disabled={!(trash || []).length}
              title="휴지통의 모든 항목을 영구 삭제합니다">
              <Trash2 size={14} /> 휴지통 비우기
            </button>
            <span className="archive-sub">지운 지 {TRASH_KEEP_DAYS}일이 지난 항목은 저절로 영구 삭제됩니다.</span>
          </div>
        )}

        <div className="archive-layout">
          <div className="archive-list">
            {loading ? <p className="archive-empty">불러오는 중…</p>
              : list.length === 0 ? (
                <p className="archive-empty">
                  {tab === 'log'
                    ? (listEvents.length ? '조건에 맞는 기록이 없습니다.' : '아직 기록이 없습니다. 명세서를 저장·수정·삭제하면 자동으로 쌓입니다.')
                    : (trashGroups.length ? '조건에 맞는 것이 없습니다.' : '휴지통이 비어 있습니다.')}
                </p>
              ) : (
                <>
                  <table className="data-table history-table archive-table">
                    <thead>
                      <tr>
                        {tab === 'trash' && (
                          <th style={{ width: '1.8rem' }} onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" checked={allShownChecked} onChange={toggleAll} title="보이는 것 모두 고르기" />
                          </th>
                        )}
                        <th style={{ width: '7.2rem' }}>{tab === 'log' ? '때' : '지운 때'}</th>
                        {tab === 'log' && <th style={{ width: '3rem' }}>동작</th>}
                        <th style={{ width: '5.4rem' }}>작성일자</th>
                        <th style={{ width: '24%' }}>상호명</th>
                        <th>제목 · 내용</th>
                        <th className="num" style={{ width: '9.5rem' }}>금액</th>
                        {tab === 'trash' && <th style={{ width: '5.2rem' }} title={`지운 지 ${TRASH_KEEP_DAYS}일이 지나면 저절로 영구 삭제됩니다`}>자동 삭제</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {list.slice(0, limit).map((r) => (
                        <tr key={r.key} onClick={() => setSelected(r.key)} className={selected === r.key ? 'is-selected' : undefined}>
                          {tab === 'trash' && (
                            <td onClick={(e) => e.stopPropagation()}>
                              <input type="checkbox" checked={checked.has(r.key)} onChange={() => toggleCheck(r.key)} />
                            </td>
                          )}
                          <td>{formatAt(tab === 'log' ? r.at : r.deletedAt)}</td>
                          {tab === 'log' && <td className={`log-action log-action--${r.action}`}>{ACTION_LABEL[r.action] || r.action}</td>}
                          <td>{r.date}</td>
                          <td>{r.companyName}</td>
                          <td title={r.names.join(', ')}>
                            {perPage
                              ? <span className="history-pages-badge" style={{ marginRight: '0.3rem' }}>{r.pageNo}</span>
                              : pageCount(r) > 1 && <span className="history-pages-badge" style={{ marginRight: '0.3rem' }}>{pageCount(r)}장</span>}
                            {r.title && <strong>{r.title} </strong>}
                            <span className="history-summary-sub">{r.names[0] || ''}{r.names.length > 1 ? ` 외 ${r.names.length - 1}줄` : ''}</span>
                          </td>
                          <td className="num">
                            {tab === 'log' && r.action === 'change' && r.supplyBefore !== r.supply
                              ? <span title={`바뀌기 전 ${won(r.supplyBefore)}`}>{won(r.supply)}<span className="archive-was"> (전 {won(r.supplyBefore)})</span></span>
                              : won(r.supply)}
                          </td>
                          {tab === 'trash' && <td className="archive-sub">{daysLeftInTrash(r.deletedAt)}일 뒤</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="archive-more">
                    {Math.min(limit, list.length).toLocaleString()} / {list.length.toLocaleString()}건
                    {list.length > limit && <button className="btn" onClick={() => setLimit(limit + PAGE_SIZE)}>더 보기</button>}
                  </div>
                </>
              )}
          </div>

          <div className="archive-detail">
            {selectedEvent ? <EventDetail key={selectedEvent.key} event={selectedEvent} log={log} />
              : selectedTrash ? <TrashDetail key={selectedTrash.key} group={selectedTrash} log={log}
                events={perPage ? pageEvents : events} perPage={perPage} onRestored={() => setSelected(null)} />
                : <p className="archive-empty">왼쪽 목록에서 하나를 누르면 여기에 자세한 내용이 나옵니다.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- 한 일(event)의 자세한 내용: 그 때 상태 / 바뀌기 전 / 바뀐 점 / 지금, 그리고 복구 ----
function EventDetail({ event, log }) {
  const current = useStore((s) => s.transactions);
  // 장 단위로 고른 일이면 그 장 하나만 본다.
  const only = (pages) => (event.pageId ? pages.filter((t) => String(t.id) === event.pageId) : pages);
  const after = useMemo(() => only(stateAt(log, current, event.groupKey, event.maxSeq)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [log, current, event]);
  const before = useMemo(() => only(stateAt(log, current, event.groupKey, event.minSeq - 1)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [log, current, event]);
  const now = useMemo(() => (event.pageId
    ? current.filter((t) => String(t.id) === event.pageId)
    : currentPages(current, event.groupKey)), [current, event]);
  const isDelete = event.action === 'delete';
  const isAdd = event.action === 'add';
  const [mode, setMode] = useState(isDelete ? 'before' : event.action === 'change' ? 'diff' : 'after');
  const changedIds = new Set(event.entries.map((e) => String(e.id)));

  const modes = [
    ['after', isDelete ? '지운 뒤' : '이 때 저장된 상태'],
    ['before', isDelete ? '지우기 전(지운 내용)' : '바뀌기 전'],
    ...(event.action === 'change' ? [['diff', '바뀐 점']] : []),
    ['now', '지금'],
  ].filter(([k]) => !(isAdd && k === 'before'));
  const shown = mode === 'after' ? after : mode === 'before' ? before : now;

  return (
    <div className="archive-event">
      <div className="archive-event__head">
        <span className={`log-action log-action--${event.action}`}>{ACTION_LABEL[event.action]}</span>
        <strong>{formatAt(event.at)}</strong>
        <span>{event.companyName}</span>
        <span>{event.date}</span>
        {event.title && <span className="archive-title">{event.title}</span>}
      </div>
      <p className="archive-sub">
        {event.pageId ? (
          <>장 단위로 보는 중: <b>{event.pageNo}</b> 하나만 보고 복구합니다{now.length ? '' : ' · 이 장은 지금 없음(지워짐)'}</>
        ) : (
          <>
            이 일로 {isDelete ? '지운' : isAdd ? '추가한' : '바뀐'} 장: {event.entries.map((e) => `${e.page || 1}장`).join(', ')}
            {' · '}그때 이 명세서는 {after.length || before.length}장{now.length ? `, 지금은 ${now.length}장` : ', 지금은 없음(지워짐)'}
          </>
        )}
      </p>

      <div className="archive-modes">
        {modes.map(([k, label]) => (
          <button key={k} className={`btn ${mode === k ? 'btn-primary' : ''}`} onClick={() => setMode(k)}>{label}</button>
        ))}
      </div>

      {mode === 'diff'
        ? <DiffView before={before} after={after} />
        : <StatementPages pages={shown} highlightIds={mode === 'now' ? null : changedIds}
          emptyText={mode === 'now' ? '이 명세서는 지금 없습니다(지워졌거나 다른 명세서로 합쳐짐).' : '이때는 이 명세서가 없었습니다.'}
          actions={mode === 'now' || event.pageId || shown.length < 2 ? null
            : (tx) => <PageRestoreButtons tx={tx} at={event.at} label={mode === 'before' ? '바뀌기 전' : '이 때'} current={current} />} />}

      <RestoreBox event={event} before={before} after={after} now={now} />
    </div>
  );
}

function RestoreBox({ event, before, after, now }) {
  const isAdd = event.action === 'add';
  const options = [
    ...(before.length ? [['before', event.action === 'delete' ? '지우기 전 상태' : '바뀌기 전 상태', before]] : []),
    ...(after.length ? [['after', isAdd ? '추가했을 때 상태' : '이 때 저장된 상태', after]] : []),
  ];
  const [which, setWhich] = useState(options[0]?.[0] || 'after');
  if (!options.length) return null;
  const [, label, pages] = options.find(([k]) => k === which) || options[0];
  const sameAsNow = sameState(pages, now);

  const one = Boolean(event.pageId);   // 장 단위: 그 장 하나만
  const copy = () => {
    const res = restoreStateAsCopy(pages, event.at);
    if (res) announceSave('사본으로 복구했습니다', `${formatAt(event.at)} ${label}(${one ? event.pageNo : `${pages.length}장`})을 새 명세서로 더했습니다. 저장된 내역에서 제목 끝 '(복구 …)'로 찾을 수 있습니다.`);
  };
  const revert = () => {
    if (one) {
      if (!window.confirm(`${now.length ? `지금 이 장(${event.pageNo})을` : '지금은 없는 이 장을'} ${formatAt(event.at)} ${label}로 되돌립니다. 같은 명세서의 다른 장은 그대로입니다.\n`
        + '지금 내용은 사라지지 않고 변경 기록에 남아 언제든 다시 꺼낼 수 있습니다.\n\n계속할까요?')) return;
      revertPageTo(pages[0]);
      announceSave('되돌렸습니다', `${event.companyName} ${event.pageNo}만 ${formatAt(event.at)} ${label}로 되돌렸습니다.`);
      return;
    }
    if (!window.confirm(`${now.length ? `지금 이 명세서(${now.length}장)를` : '지금은 없는 이 명세서를'} ${formatAt(event.at)} ${label}(${pages.length}장)로 되돌립니다.\n`
      + '지금 내용은 사라지지 않고 변경 기록·휴지통에 남아 언제든 다시 꺼낼 수 있습니다.\n\n계속할까요?')) return;
    revertGroupTo(event.groupKey, pages);
    announceSave('되돌렸습니다', `${event.companyName} 명세서를 ${formatAt(event.at)} ${label}로 되돌렸습니다.`);
  };

  return (
    <div className="archive-restore">
      <div className="archive-restore__title"><RotateCcw size={14} /> 복구</div>
      {options.length > 1 && (
        <div className="archive-restore__which">
          {options.map(([k, l, p]) => (
            <label key={k}>
              <input type="radio" checked={which === k} onChange={() => setWhich(k)} /> {l} ({p.length}장 · {won(p.reduce((a, t) => a + sumSupply(t.items), 0))}원)
            </label>
          ))}
        </div>
      )}
      <div className="archive-restore__buttons">
        <button className="btn" onClick={copy} title="지금 명세서는 그대로 두고, 고른 상태를 새 명세서로 더합니다">
          <Copy size={14} /> {one ? '이 장만 사본으로 복구' : '사본으로 복구'}
        </button>
        <button className="btn btn-primary" onClick={revert} disabled={sameAsNow}
          title={sameAsNow ? '지금과 같은 상태입니다' : '지금 명세서를 고른 상태로 바꿉니다(지금 내용은 기록에 남음)'}>
          <RotateCcw size={14} /> {one ? '이 장만 이 상태로 되돌리기' : '이 상태로 되돌리기'}
        </button>
        {sameAsNow && <span className="archive-sub">지금과 같은 상태입니다.</span>}
      </div>
      <p className="archive-sub" style={{ marginTop: '0.35rem' }}>
        사본으로 복구: 지금 명세서는 그대로 두고 새 명세서로 더합니다. · 되돌리기: 지금 명세서를 이 상태로 바꿉니다(지금 내용은 변경 기록·휴지통에 남습니다).
      </p>
    </div>
  );
}

// ---- 명세서 단위로 볼 때 장마다 붙는 복구 단추: 그 장 하나만 사본으로 / 그 장만 되돌리기 ----
function PageRestoreButtons({ tx, at, label, current }) {
  const cur = current.find((t) => String(t.id) === String(tx.id));
  const same = cur && sameState([tx], [cur]);
  const no = `${String(tx.pageLabel || '').trim() || tx.page || 1}장`;
  const copy = () => {
    if (restoreStateAsCopy([tx], at)) announceSave('사본으로 복구했습니다', `${formatAt(at)} ${label} ${no}을 한 장짜리 새 명세서로 더했습니다.`);
  };
  const revert = () => {
    if (!window.confirm(`${cur ? `지금 ${no}을` : `지금은 없는 ${no}을`} ${formatAt(at)} ${label} 상태로 되돌립니다. 다른 장은 그대로입니다.\n`
      + '지금 내용은 변경 기록에 남습니다. 계속할까요?')) return;
    revertPageTo(tx);
    announceSave('되돌렸습니다', `${no}만 ${formatAt(at)} ${label} 상태로 되돌렸습니다.`);
  };
  return (
    <span className="archive-page__actions">
      <button className="btn" onClick={copy} title="이 장 하나만 한 장짜리 새 명세서로 더합니다(지금 명세서는 그대로)"><Copy size={12} /> 이 장만 사본</button>
      <button className="btn" onClick={revert} disabled={same} title={same ? '지금과 같은 상태입니다' : '이 장만 이 상태로 바꿉니다(다른 장은 그대로)'}>
        <RotateCcw size={12} /> 이 장만 되돌리기
      </button>
    </span>
  );
}

// ---- 휴지통 한 묶음: 지운 내용 + 그 명세서의 기록 전부 ----
function TrashDetail({ group, log, events, perPage, onRestored }) {
  // 장 단위면 그 장의 기록만, 명세서 단위면 그 묶음(과 지운 장들)의 기록 전부
  const history = useMemo(() => events.filter((ev) => (perPage
    ? ev.pageId === String(group.pages[0]?.id)
    : ev.groupKey === group.groupKey || ev.entries.some((e) => group.pages.some((p) => String(p.id) === String(e.id))))),
  [events, group, perPage]);
  const [openKey, setOpenKey] = useState(null);
  const opened = history.find((ev) => ev.key === openKey);

  const restore = async () => {
    const n = await restoreTrashEntries(group.entries);
    announceSave('되살렸습니다', `휴지통에서 ${n}장을 되살렸습니다. 저장된 내역 목록에서 볼 수 있습니다.`);
    onRestored();
  };
  const purge = async (entries, what) => {
    if (!window.confirm(`${what}을(를) 휴지통에서 영구 삭제합니다.\n영구 삭제한 것은 되살릴 수 없습니다. 계속할까요?`)) return;
    const n = await deleteTrashForever(entries);
    announceSave('영구 삭제했습니다', `휴지통에서 ${n}장을 영구 삭제했습니다.`);
    if (entries.length >= group.entries.length) onRestored();
  };
  const pageNo = (tx) => `${String(tx.pageLabel || '').trim() || tx.page || 1}장`;
  // 묶음 중 한 장만 되살리기(나머지는 휴지통에 남는다)
  const restoreOne = async (tx) => {
    const entry = group.entries.find((e) => String(e.tx.id) === String(tx.id));
    if (!entry) return;
    await restoreTrashEntries([entry]);
    const no = `${String(tx.pageLabel || '').trim() || tx.page || 1}장`;
    announceSave('되살렸습니다', `휴지통에서 ${no}만 되살렸습니다. 나머지 장은 휴지통에 그대로 있습니다.`);
    if (group.entries.length === 1) onRestored();
  };

  return (
    <div className="archive-event">
      <div className="archive-event__head">
        <span className="log-action log-action--delete">삭제</span>
        <strong>{formatAt(group.deletedAt)}</strong>
        <span>{group.companyName}</span>
        <span>{group.date}</span>
        {group.title && <span className="archive-title">{group.title}</span>}
      </div>
      <div className="archive-restore">
        <div className="archive-restore__buttons">
          <button className="btn btn-primary" onClick={restore}>
            <RotateCcw size={14} /> {perPage ? `이 장(${group.pageNo})만 되살리기` : group.pages.length > 1 ? `${group.pages.length}장 모두 되살리기` : '되살리기'}
          </button>
          <button className="btn btn-danger-outline" onClick={() => purge(group.entries, perPage ? `이 장(${group.pageNo})` : `이 명세서 ${group.pages.length}장`)}>
            <Trash2 size={14} /> 영구 삭제
          </button>
          <span className="archive-sub">
            되살리면 원래 자리로 돌아옵니다(같은 명세서가 이미 있으면 사본으로). {daysLeftInTrash(group.deletedAt)}일 뒤 저절로 영구 삭제됩니다.
          </span>
        </div>
      </div>

      <div className="archive-section-title">지운 내용 ({group.pages.length}장)</div>
      <StatementPages pages={group.pages}
        actions={group.pages.length > 1 ? (tx) => (
          <span className="archive-page__actions">
            <button className="btn" onClick={() => restoreOne(tx)} title="이 장만 되살립니다(나머지 장은 휴지통에 남음)">
              <RotateCcw size={12} /> 이 장만 되살리기
            </button>
            <button className="btn btn-danger-outline" title="이 장만 휴지통에서 영구 삭제합니다(나머지 장은 남음)"
              onClick={() => purge(group.entries.filter((e) => String(e.tx.id) === String(tx.id)), pageNo(tx))}>
              <Trash2 size={12} /> 이 장만 영구 삭제
            </button>
          </span>
        ) : null} />

      <div className="archive-section-title">{perPage ? '이 장의 기록' : '이 명세서의 기록'} ({history.length}건) — 누르면 그 때의 상태를 보고 복구할 수 있습니다</div>
      {history.length === 0 ? <p className="archive-empty">남은 기록이 없습니다.</p> : (
        <table className="data-table history-table archive-table">
          <thead>
            <tr>
              <th style={{ width: '7.2rem' }}>때</th>
              <th style={{ width: '3rem' }}>동작</th>
              <th>장</th>
              <th className="num" style={{ width: '6.5rem' }}>금액</th>
            </tr>
          </thead>
          <tbody>
            {history.map((ev) => (
              <tr key={ev.key} onClick={() => setOpenKey(openKey === ev.key ? null : ev.key)} className={openKey === ev.key ? 'is-selected' : undefined}>
                <td>{formatAt(ev.at)}</td>
                <td className={`log-action log-action--${ev.action}`}>{ACTION_LABEL[ev.action]}</td>
                <td>{perPage ? ev.pageNo : ev.entries.map((e) => `${e.page || 1}장`).join(', ')} · {ev.lines}줄{ev.title ? ` · ${ev.title}` : ''}</td>
                <td className="num">{won(ev.supply)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {opened && (
        <div className="archive-nested">
          <EventDetail key={opened.key} event={opened} log={log} />
        </div>
      )}
    </div>
  );
}

// ---- 명세서 장들을 표로 ----
const COLS = [
  ['date', '날짜'], ['name', '품목'], ['spec', '규격'], ['qty', '수량', true], ['price', '단가', true],
  ['supply', '공급가액', true], ['tax', '세액', true],
];
const noteOf = (i) => String(i.printNote ?? i.note ?? '');

function ItemsTable({ rows }) {
  // rows: [{ item, kind }]
  const supply = rows.filter((r) => r.kind !== 'removed').reduce((a, r) => a + (Number(r.item.supply) || 0), 0);
  const tax = rows.filter((r) => r.kind !== 'removed').reduce((a, r) => a + (Number(r.item.tax) || 0), 0);
  // 줄 번호: 빠진 줄은 세지 않는다
  const numbers = rows.reduce((acc, r) => [...acc, (acc.length ? acc[acc.length - 1] : 0) + (r.kind === 'removed' ? 0 : 1)], []);
  return (
    <table className="data-table archive-items">
      <thead>
        <tr>
          <th style={{ width: '2rem' }}>No</th>
          {COLS.map(([k, l, num]) => <th key={k} className={num ? 'num' : undefined}>{l}</th>)}
          <th>비고</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const no = numbers[i];
          return (
            <tr key={i} className={r.kind !== 'same' ? `archive-row--${r.kind}` : undefined}>
              <td>{r.kind === 'removed' ? '−' : r.kind === 'added' ? `+${no}` : no}</td>
              {COLS.map(([k, , num]) => (
                <td key={k} className={num ? 'num' : undefined}>{num ? won(r.item[k]) : String(r.item[k] ?? '')}</td>
              ))}
              <td>{noteOf(r.item)}</td>
            </tr>
          );
        })}
        <tr className="archive-total">
          <td colSpan={6}>합계</td>
          <td className="num">{won(supply)}</td>
          <td className="num">{won(tax)}</td>
          <td className="num">{won(supply + tax)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function PageHead({ tx, index, count, changed, actions }) {
  const companies = useStore((s) => s.companies);
  const receiver = tx.snapshot?.receiver?.name || companies.find((c) => c.id === tx.receiverId)?.name;
  return (
    <div className="archive-page__head">
      {count > 1 && <span className="history-pages-badge">{index + 1}/{count}장</span>}
      {String(tx.pageLabel || '').trim() && <span className="history-pages-badge" title="이 장에 쓴 장 번호">No. {tx.pageLabel}</span>}
      <strong>{tx.date}</strong>
      <span>{tx.companyName}{receiver && receiver !== tx.companyName ? ` (공급받는자: ${receiver})` : ''}</span>
      {tx.title && <span className="archive-title">{tx.title}</span>}
      {changed && <span className="archive-changed">이 일로 바뀐 장</span>}
      {actions}
    </div>
  );
}

function StatementPages({ pages, highlightIds = null, emptyText = '내용이 없습니다.', actions = null }) {
  if (!pages.length) return <p className="archive-empty">{emptyText}</p>;
  return pages.map((tx, i) => (
    <div className="archive-page" key={`${tx.id}-${i}`}>
      <PageHead tx={tx} index={i} count={pages.length} changed={highlightIds?.has(String(tx.id)) && pages.length > 1}
        actions={actions ? actions(tx) : null} />
      <ItemsTable rows={(tx.items || []).map((item) => ({ item, kind: 'same' }))} />
    </div>
  ));
}

function DiffView({ before, after }) {
  const companies = useStore((s) => s.companies);
  const suppliers = useStore((s) => s.suppliers);
  const nameOf = (c) => {
    if (c.key === 'receiverId') return (v) => companies.find((x) => x.id === v)?.name || v;
    if (c.key === 'supplierId') return (v) => suppliers.find((x) => x.id === v)?.name || v;
    return (v) => v;
  };
  const ids = [];
  [...after, ...before].forEach((t) => { if (!ids.includes(String(t.id))) ids.push(String(t.id)); });
  const parts = ids.map((id) => {
    const b = before.find((t) => String(t.id) === id);
    const a = after.find((t) => String(t.id) === id);
    const rows = diffItems(b?.items || [], a?.items || []);
    const changes = fieldChanges(b, a);
    const same = b && a && !changes.length && rows.every((r) => r.kind === 'same');
    return { id, a, b, rows, changes, same };
  }).filter((p) => !p.same);
  if (!parts.length) return <p className="archive-empty">품목·작성일자·상호·제목은 그대로입니다(공급자·공급받는자 정보나 출력 설정만 바뀜).</p>;
  return (
    <>
      <p className="archive-sub">
        <span className="archive-legend archive-row--added">더해진 줄</span>
        <span className="archive-legend archive-row--removed">빠진 줄</span>
        고친 줄은 빠진 줄(전)과 더해진 줄(후)로 나란히 보입니다.
      </p>
      {parts.map(({ id, a, b, rows, changes }) => (
        <div className="archive-page" key={id}>
          <PageHead tx={a || b} index={(a || b).page ? (a || b).page - 1 : 0} count={Math.max(after.length, before.length)} />
          {!b && <p className="archive-sub archive-row--added">새로 생긴 장</p>}
          {!a && <p className="archive-sub archive-row--removed">빠진 장</p>}
          {changes.length > 0 && (
            <ul className="archive-fields">
              {changes.map((c) => <li key={c.key}><b>{c.label}</b>: {String(nameOf(c)(c.before)) || '(없음)'} → {String(nameOf(c)(c.after)) || '(없음)'}</li>)}
            </ul>
          )}
          <ItemsTable rows={rows} />
        </div>
      ))}
    </>
  );
}

export default ArchiveView;
