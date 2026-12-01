import React, { useState, useRef, useMemo, useEffect } from 'react';
import useStore, { resolveSupplier } from '../store';
import { openPrintPreview } from '../lib/printPreview';
import { useItemFilters } from '../hooks/useItemFilters';
import { filterItems, isFilterActive, filtersKey } from '../lib/itemTableView';
import TransactionPrintTemplate from './TransactionPrintTemplate';
import { Printer, Trash2, Plus, Save, Link2, Unlink, DatabaseBackup, Download, Upload, FileSpreadsheet, Copy, RefreshCw, Settings, CheckCircle2, X } from 'lucide-react';
import {
  useJsonBackupStatus, reconnectJsonBackup, disconnectJsonBackup, writeJsonNow,
  downloadBackup, parseBackup, summarizeRestore, applyRestore,
} from '../lib/jsonBackup';
import {
  useExcelBackupStatus, connectExcelBackup, connectExistingExcel, reconnectExcelBackup, disconnectExcelBackup, writeExcelNow,
} from '../lib/transactionExcelSync';
import { buildViewWorkbook, buildStatementWorkbook, downloadWorkbook, stamped } from '../lib/excelViewWriter';
import { stampToPng } from '../lib/stampImage';
import { applyItemChange } from '../lib/transactionItems';
import { createItemForFilters } from '../lib/itemTableView';
import { receiverInfo } from '../lib/companyLookup';
import { listContext, summarizeForList, receiverMatchFor } from '../lib/statementView';
import { parseLegacyImportFile, parseLegacyImportData, summarizeImport, mergeCompanies } from '../lib/legacyImport';
import { readTradetaxGdb } from '../lib/legacyGdb';
import { isGdbLinkSupported, loadGdbLink, pickGdbLink, clearGdbLink, readGdbLink } from '../lib/legacyGdbLink';
import { toDateKey, isWithinRange } from '../lib/dateRange';
import TransactionItemsTable from './TransactionItemsTable';
import CollapsibleCard from './CollapsibleCard';
import { applyOverride, patchFor } from '../lib/partyOverride';
import { PartiesPanel } from './StatementPartiesCard';
import PrintOptions from './PrintOptions';
import { announceSave } from '../lib/saveFeedback';
import { loadChangeLog, loadTrash } from '../lib/transactionDb';
import { groupKeyOf, buildGroupView, effectiveTitle, effectiveDate, pageFieldsOf, createdOrder } from '../lib/statementPages';
import { PRINT_ROWS_PER_PAGE } from '../lib/transactionItems';

// 한 번에 그리는 최대 줄 수. 가져온 내역이 수천 건이라 전부 그리면 목록이 버벅인다.
const VISIBLE_LIMIT = 500;

const pad2 = (n) => String(n).padStart(2, '0');
const won = (n) => n.toLocaleString();
const fmtDate = (key, raw) => (key ? `${key.slice(0, 4)}.${key.slice(4, 6)}.${key.slice(6, 8)}` : (raw || ''));

// 기간 칸이 정확히 한 해(quarter 0)나 한 분기이면 그 값. 비어 있으면 전체. 그 밖에는 null(직접 입력).
function periodOf(fromKey, toKey) {
  if (!fromKey && !toKey) return { year: '', quarter: 0 };
  if (!fromKey || !toKey || fromKey.slice(0, 4) !== toKey.slice(0, 4)) return null;
  const year = fromKey.slice(0, 4);
  const md = `${fromKey.slice(4)}-${toKey.slice(4)}`;
  if (md === '0101-1231') return { year, quarter: 0 };
  for (let q = 1; q <= 4; q += 1) {
    const last = new Date(Number(year), q * 3, 0).getDate();
    if (md === `${pad2(q * 3 - 2)}01-${pad2(q * 3)}${pad2(last)}`) return { year, quarter: q };
  }
  return null;
}

// 연도/분기 -> 기간 칸 글자(yy/mm/dd). quarter 0이면 그해 전체.
function periodRange(year, quarter) {
  const [m1, m2] = quarter ? [quarter * 3 - 2, quarter * 3] : [1, 12];
  const last = new Date(Number(year), m2, 0).getDate();
  const yy = String(year).slice(2);
  return [`${yy}/${pad2(m1)}/01`, `${yy}/${pad2(m2)}/${pad2(last)}`];
}

// 처음 열었을 때의 기간: 이 PC 시계 기준 올해의 지금 분기.
function currentPeriodRange() {
  const now = new Date();
  return periodRange(now.getFullYear(), Math.floor(now.getMonth() / 3) + 1);
}

// 명세서에 고정할 공급자·공급받는자 칸(도장 그림은 빼고 — 커서 명세서마다 넣지 않는다)
const PRINTED_FIELDS = ['id', 'name', 'regNo', 'president', 'address', 'businessType', 'businessItem', 'phone', 'account'];
const pickPrinted = (p) => Object.fromEntries(PRINTED_FIELDS.map((f) => [f, p?.[f] ?? '']));

function History() {
  const {
    transactions, transactionsLoaded, lastSaved, companies, deleteTransaction, saveStatement,
    importTransactions, setCompanies,
  } = useStore();
  const [selectedTx, setSelectedTx] = useState(null);
  // 창에서 공급자·공급받는자·비고 설정을 바꿨는지(닫을 때 저장 안 한 수정이 있는지 묻는 데 쓴다).
  const [partiesDirty, setPartiesDirty] = useState(false);
  // 저장할 때 골랐던 공급자로 다시 찍는다. 예전 프로그램에서 가져온 내역처럼 기록이
  // 없거나, 그 공급자를 지웠으면 기본 공급자.
  const supplier = useStore((state) => resolveSupplier(state, selectedTx?.supplierId));
  // 자동 작성에서 이 명세서만 고쳐 둔 공급자/공급받는자 칸. 여기서는 고치지 않고 출력에만 반영한다.
  // 발행할 때 고정해 둔 값(snapshot)이 있으면 그것을 그대로 보이고 찍는다 — 나중에 공급자·거래처 정보를
  // 고쳐도 이 명세서는 발행한 그대로다. 여기서 공급자·공급받는자를 다른 곳으로 바꿔 고르면 그 부분만 새로 정한다.
  const snapSupplier = selectedTx?.snapshot?.supplier;
  const snapReceiver = selectedTx?.snapshot?.receiver;
  const printSupplier = snapSupplier
    ? { ...supplier, ...snapSupplier }
    : applyOverride(supplier, selectedTx?.supplierOverride?.[supplier.id]);

  // 공급받는자: 저장할 때 고른 거래처(receiverId). 이 기능 전에 저장돼 엑셀 이름('가나')만
  // 남아 있거나 그 거래처를 지웠으면, 자동 작성과 같은 방식으로 이름을 비교해 찾는다.
  const receiverAliases = useStore((state) => state.receiverAliases);
  const receiverMatch = useMemo(
    () => (selectedTx ? receiverMatchFor(selectedTx, companies, receiverAliases) : null),
    [selectedTx, companies, receiverAliases],
  );
  const receiverBase = selectedTx && receiverInfo(receiverMatch.company, selectedTx.companyName);
  const receiverPatch = selectedTx && patchFor(selectedTx.receiverOverride, receiverMatch.company?.id ?? '');
  const printReceiver = selectedTx && (snapReceiver ? { ...snapReceiver } : applyOverride(receiverBase, receiverPatch));
  // 이 명세서의 출력 설정(비고 칸) — 고정 값이 없으면 지금 기본 설정
  const globalPrintOptions = useStore((state) => state.printOptions);
  const txPrintOptions = selectedTx?.snapshot?.printOptions || globalPrintOptions;
  const setTxPrintOptions = (patch) => {
    setPartiesDirty(true);
    setSelectedTx({
      ...selectedTx, snapshot: { ...(selectedTx.snapshot || {}), printOptions: { ...txPrintOptions, ...patch } },
    });
  };
  // 저장할 때 명세서에 고정할 값: 지금 화면에 보이는(찍히는) 그대로.
  const snapshotForSave = () => ({
    ...(selectedTx.snapshot || {}),
    supplier: pickPrinted(printSupplier),
    receiver: pickPrinted(printReceiver),
    printOptions: { ...txPrintOptions },
    at: selectedTx.snapshot?.at || new Date().toISOString(),
  });
  // 공급자·공급받는자를 다른 곳으로 바꿔 고르면 그 부분의 고정 값을 지우고 새로 정한다(저장할 때 다시 고정됨).
  const chooseSupplier = (id) => {
    const snapshot = selectedTx.snapshot ? { ...selectedTx.snapshot } : undefined;
    if (snapshot) delete snapshot.supplier;
    setPartiesDirty(true);
    setSelectedTx({ ...selectedTx, supplierId: id, snapshot });
  };
  const chooseReceiver = (id) => {
    const snapshot = selectedTx.snapshot ? { ...selectedTx.snapshot } : undefined;
    if (snapshot) delete snapshot.receiver;
    setPartiesDirty(true);
    setSelectedTx({ ...selectedTx, receiverId: id, snapshot });
  };
  const printRef = useRef();
  const importInputRef = useRef();
  const restoreInputRef = useRef();
  const jsonBackup = useJsonBackupStatus();
  const [jsonError, setJsonError] = useState('');
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [fromDate, setFromDate] = useState(() => currentPeriodRange()[0]);
  const [toDate, setToDate] = useState(() => currentPeriodRange()[1]);
  const [companyFilter, setCompanyFilter] = useState('');
  const [companySearch, setCompanySearch] = useState('');   // 검색어
  // 검색 기준: 'all' 상호·제목·내용 / 'name' 상호만 / 'text' 제목·내용(품목·규격)
  const [searchScope, setSearchScope] = useState('all');
  // '' = 정렬 안 함: 저장한 순서(처음 저장한 시각, lib/statementPages.createdOrder). 내림차순이면 최근 저장이 위.
  const [sortKey, setSortKey] = useState('');   // '' | date | name | amount
  const [sortDesc, setSortDesc] = useState(true);

  // 목록 한 줄에 보여줄 값. 기존 프로그램 목록처럼 작성일자 / 내용 / 상호명 / 금액 / 세액 / 합계.
  //  - 상호명: 엑셀 이름('가나')이 아니라 실제로 인쇄되는 공급받는자 상호
  //  - 내용: 첫 품목 + '외 N종' (기존 프로그램이 만들던 방식)
  // 엑셀 보기 파일의 '목록' 시트도 같은 함수(statementView.summarizeForList)를 쓴다.
  // 검색용 글자도 여기서 한 번 만들어 둔다(공백 빼고 소문자): 제목(비어 있으면 그 묶음 1장 제목)과
  // 내용(모든 줄의 품목·규격, 합친 줄은 원본 줄까지).
  const rows = useMemo(() => {
    const ctx = listContext(companies, receiverAliases);
    const firstPageTitle = new Map();
    transactions.forEach((t) => {
      const k = groupKeyOf(t);
      const cur = firstPageTitle.get(k);
      if (!cur || (t.page || 1) < cur.page) firstPageTitle.set(k, { page: t.page || 1, title: t.title || '' });
    });
    const norm = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();
    return transactions.map((tx) => {
      const r = summarizeForList(tx, ctx);
      const lines = (tx.items || []).flatMap((it) => [it, ...(it.mergedFrom || [])]);
      return {
        ...r,
        searchTitle: norm(tx.title || firstPageTitle.get(groupKeyOf(tx))?.title),
        searchContent: norm(lines.map((it) => `${it.name || ''} ${it.spec || ''}`).join('|')),
        order: createdOrder(tx),
      };
    });
  }, [transactions, companies, receiverAliases]);

  const yearOptions = useMemo(
    // 올해는 내역이 아직 없어도 넣는다 — 처음 기간이 올해라서 목록에 없으면 '직접 입력'으로 보인다.
    () => [...new Set([String(new Date().getFullYear()), ...rows.map((r) => r.dateKey.slice(0, 4)).filter(Boolean)])].sort().reverse(),
    [rows]
  );

  const fromKey = toDateKey(fromDate);
  const toKey = toDateKey(toDate);

  // 거래처 고르기 목록: 저장된 내역 전체가 아니라 지금 조건(기간, 검색어)에서 실제로 내역이 있는 상호만.
  // 검색어는 공백·대소문자를 무시하고, 검색 기준(searchScope)에 따라 상호명 / 제목·내용에 들어 있는지로 본다.
  const searchKey = companySearch.replace(/\s+/g, '').toLowerCase();
  const matchesSearch = (r) => {
    if (!searchKey) return true;
    const inName = searchScope !== 'text' && r.sortName.toLowerCase().includes(searchKey);
    const inText = searchScope !== 'name' && (r.searchTitle.includes(searchKey) || r.searchContent.includes(searchKey));
    return inName || inText;
  };
  const companyOptions = useMemo(
    () => [...new Set(rows
      .filter((r) => isWithinRange(r.tx.date, fromKey, toKey) && matchesSearch(r))
      .map((r) => r.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, fromKey, toKey, searchKey, searchScope]
  );
  // 기간이나 검색어를 바꿔서 골라 둔 거래처가 목록에서 사라졌으면 그 선택은 없는 것으로 본다.
  const activeCompany = companyOptions.includes(companyFilter) ? companyFilter : '';
  const filterActive = Boolean(fromKey || toKey || activeCompany || searchKey);

  // 이 화면은 탭을 옮겨도 살아 있다(필터·고른 명세서가 그대로 남도록). 그래서 다른 화면에서 저장한 명세서가
  // 여기 걸려 있는 기간/거래처 조건에 가려 "저장이 안 된 것처럼" 보이거나, 같은 명세서를 옛 사본으로
  // 들고 있다가 나중에 덮어쓰는 일이 생긴다. 새로 저장된 것이 있으면(렌더 중에 한 번만):
  //  - 그 명세서가 지금 조건에 가려지면 기간/거래처 조건을 풀어서 목록에 보이게 하고
  //  - 그 명세서를 열어 둔 상태였으면 저장된 최신 내용으로 바꾼다.
  const [seenSaveSeq, setSeenSaveSeq] = useState(lastSaved?.seq || 0);
  // 창에서 '이 장 저장'을 한 경우: 창은 그대로 둔다(다른 장에 고친 것이 아직 저장 전일 수 있다).
  const [keepOpenSeq, setKeepOpenSeq] = useState(0);
  if (lastSaved && lastSaved.seq !== seenSaveSeq) {
    setSeenSaveSeq(lastSaved.seq);
    const keepOpen = lastSaved.seq === keepOpenSeq;
    const savedRow = rows.find((r) => r.tx.id === lastSaved.id);
    if (savedRow) {
      if (companyFilter && savedRow.name !== companyFilter) setCompanyFilter('');
      if (searchKey && !matchesSearch(savedRow)) setCompanySearch('');
      if (!isWithinRange(savedRow.tx.date, fromKey, toKey)) { setFromDate(''); setToDate(''); }
      if (!keepOpen && selectedTx?.id === savedRow.tx.id) setSelectedTx(savedRow.tx);
      // 묶음 전체를 열어 둔 상태에서 그 묶음이 다른 화면에서 다시 저장됐으면 새 장들로 바꿔 연다.
      if (!keepOpen && selectedTx?.groupView && selectedTx.groupView === groupKeyOf(savedRow.tx)) {
        const members = transactions.filter((t) => groupKeyOf(t) === selectedTx.groupView)
          .sort((a, b) => (a.page || 1) - (b.page || 1));
        setSelectedTx(members.length > 1 ? buildGroupView(members) : members[0]);
      }
    }
  }

  const filtered = useMemo(() => {
    const dir = sortDesc ? -1 : 1;
    const bySave = (a, b) => a.order - b.order;
    const cmp = {
      '': bySave,
      date: (a, b) => a.dateKey.localeCompare(b.dateKey),
      name: (a, b) => a.sortName.localeCompare(b.sortName, 'ko'),
      amount: (a, b) => a.total - b.total,
    }[sortKey] || bySave;
    // 같으면 저장 순서, 그래도 같으면(한 번에 저장한 장들) 장 순서대로
    return rows
      .filter((r) => (activeCompany ? r.name === activeCompany : true))
      .filter(matchesSearch)
      .filter((r) => isWithinRange(r.tx.date, fromKey, toKey))
      .sort((a, b) => dir * cmp(a, b) || dir * bySave(a, b)
        || (groupKeyOf(a.tx) === groupKeyOf(b.tx) ? (a.tx.page || 1) - (b.tx.page || 1) : 0)
        || dir * a.dateKey.localeCompare(b.dateKey));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, activeCompany, searchKey, searchScope, fromKey, toKey, sortKey, sortDesc]);

  // 장 단위로 나눠 저장한 명세서(lib/statementPages.js)도 목록에서는 묶지 않고 장마다 한 줄이다. 장 줄에는 몇 번째
  // 장인지(직접 쓴 장 번호, 없으면 묶음 안의 순서)가 보인다. 줄을 누르면 그 명세서 전체(모든 장)가 창으로 열리고
  // 누른 장으로 내려간다 — 창에서 장 하나만 저장하거나 전체를 저장한다.
  const membersByKey = useMemo(() => {
    const map = new Map();
    transactions.forEach((t) => {
      const k = groupKeyOf(t);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(t);
    });
    map.forEach((list) => list.sort((a, b) => (a.page || 1) - (b.page || 1)));
    return map;
  }, [transactions]);
  const titleOf = (tx) => {
    const members = membersByKey.get(groupKeyOf(tx)) || [tx];
    // 그 장에 쓴 제목, 비어 있으면 1장 제목
    return effectiveTitle([tx.title], 0) || effectiveTitle([members[0]?.title], 0);
  };
  // 장 번호 표시: 직접 쓴 번호, 없으면 묶음 안의 순서(장이 하나뿐이고 번호도 없으면 표시 안 함).
  const pageNoOf = (tx) => {
    const members = membersByKey.get(groupKeyOf(tx)) || [tx];
    const label = String(tx.pageLabel || '').trim();
    if (label) return { text: `${label}장`, of: members.length };
    return members.length > 1 ? { text: `${members.indexOf(tx) + 1}장`, of: members.length } : null;
  };

  // 명세서 창 열기: 장이 여럿이면 묶음 전체를 열고 누른 장으로 내려간다.
  const [focusPage, setFocusPage] = useState({ page: 1, n: 0 });
  const openTx = (tx) => {
    const members = membersByKey.get(groupKeyOf(tx)) || [tx];
    setPartiesDirty(false);
    if (members.length > 1) {
      setSelectedTx(buildGroupView(members));
      setFocusPage((f) => ({ page: members.indexOf(tx) + 1, n: f.n + 1 }));
    } else {
      setSelectedTx(tx);
      setFocusPage((f) => ({ page: 1, n: f.n + 1 }));
    }
  };
  const modalBodyRef = useRef(null);
  useEffect(() => {
    const body = modalBodyRef.current;
    if (!body || !focusPage.n) return;
    const row = focusPage.page > 1 && body.querySelector(`tr.page-title-row[data-page="${focusPage.page}"]`);
    if (row) row.scrollIntoView({ block: 'start' });
    else body.scrollTop = 0;
  }, [focusPage]);

  // 아래 고정 줄: 지금 조회된 목록 전체의 매출 합계(화면에 다 그리지 않은 줄까지).
  const listTotals = useMemo(() => filtered.reduce(
    (acc, r) => ({ supply: acc.supply + r.supply, tax: acc.tax + r.tax, total: acc.total + r.total }),
    { supply: 0, tax: 0, total: 0 },
  ), [filtered]);

  // 연도/분기 빠른 선택. 따로 상태를 두지 않고 기간 칸을 채우기만 한다 —
  // 기간 칸이 정확히 그 연도/분기이면 그 값으로 보이고, 직접 고친 기간이면 '직접 입력'.
  const period = periodOf(fromKey, toKey);
  const setPeriod = (year, quarter) => {
    if (!year) { setFromDate(''); setToDate(''); return; }
    const [from, to] = periodRange(year, quarter);
    setFromDate(from);
    setToDate(to);
  };

  // 초기화는 처음 열었을 때와 같은 상태(올해 지금 분기)로. 전체를 보려면 연도에서 '전체'를 고른다.
  const resetFilters = () => {
    const [from, to] = currentPeriodRange();
    setFromDate(from);
    setToDate(to);
    setCompanyFilter('');
    setCompanySearch('');
  };

  // --- 엑셀 보기 파일 (보기 전용 사본: 목록/품목/합친 원본/거래처/공급자) ---
  // 연결해 두면 바뀔 때마다 자동으로 새로 쓴다(transactionExcelSync.js). 내려받기는 언제든.
  const excelBackup = useExcelBackupStatus();
  const [excelError, setExcelError] = useState('');
  const runExcel = async (action) => {
    setExcelError('');
    try {
      await action();
    } catch (err) {
      if (err.name !== 'AbortError') setExcelError('엑셀: ' + err.message);
    }
  };
  const handleExportExcel = () => runExcel(async () => {
    const [changeLog, trash] = await Promise.all([loadChangeLog().catch(() => []), loadTrash().catch(() => [])]);
    return downloadWorkbook(buildViewWorkbook(useStore.getState(), { changeLog, trash }), stamped('거래명세서-보기', 'xlsx'));
  });

  // 고른 명세서 한 건을 인쇄 양식 모양 그대로 엑셀로(지금 출력되는 상태 = 필터·수정 반영).
  const handleStatementExcel = async () => {
    if (!selectedTx) return;
    try {
      const stampPng = await stampToPng(printSupplier?.stamp);
      const wb = buildStatementWorkbook({
        tx: selectedTx, items: printItems, supplier: printSupplier, receiver: printReceiver,
        printOptions: txPrintOptions, stampPng,
      });
      const safeName = String(printReceiver?.name || selectedTx.companyName || '').replace(/[\\/:*?"<>|]/g, '_');
      await downloadWorkbook(wb, `거래명세서_${safeName}_${String(selectedTx.date || '').replace(/[^0-9]/g, '')}.xlsx`);
    } catch (err) {
      window.alert('엑셀 양식을 만들지 못했습니다: ' + err.message);
    }
  };

  // --- JSON 백업 (앱 데이터를 그대로 담는 1차 사본) ---
  const runJson = async (action) => {
    setJsonError('');
    try {
      await action();
    } catch (err) {
      if (err.name !== 'AbortError') setJsonError(err.message);
    }
  };

  const handleRestoreFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await runJson(async () => {
      const backup = parseBackup(await file.text());
      const s = summarizeRestore(backup, useStore.getState());
      const lines = [
        `${file.name} 에서 복원합니다.${backup.exportedAt ? ` (백업 시각 ${new Date(backup.exportedAt).toLocaleString()})` : ''}`,
        '',
        `거래명세서 ${backup.transactions.length.toLocaleString()}건`,
        `  · 새로 추가: ${s.added.toLocaleString()}건`,
        `  · 앱에 같은 명세서가 있지만 내용이 달라 백업 내용을 사본으로 추가: ${s.conflicts.toLocaleString()}건 (앱의 명세서는 그대로)`,
        `  · 이미 같음: ${s.unchanged.toLocaleString()}건`,
        `  · 앱에만 있어서 그대로 둠: ${s.keptOnlyInApp.toLocaleString()}건`,
        `거래처 ${s.newCompanies}곳, 공급자 ${s.newSuppliers}곳 추가 (이미 있는 것은 그대로 둡니다)`,
        '',
        '진행할까요?',
      ];
      if (!window.confirm(lines.join('\n'))) return;
      applyRestore(backup);
      setImportNotice(`JSON 백업에서 거래명세서 ${(s.added + s.conflicts).toLocaleString()}건을 추가했습니다 (앱에 있던 명세서는 하나도 바꾸지 않았습니다).`);
    });
  };

  // --- 기존 프로그램(Tradetax.gdb) 내역 가져오기 ---
  const handleImportFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';   // 같은 파일을 다시 골라도 change가 걸리도록
    if (!file) return;
    await importFromFile(file);
  };

  // '백업·가져오기' 펼침은 바깥을 누르면 접는다.
  const toolsMoreRef = useRef(null);
  useEffect(() => {
    const onDown = (e) => {
      const el = toolsMoreRef.current;
      if (el?.open && !el.contains(e.target)) el.open = false;
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, []);

  // 기존 프로그램 데이터 파일 연결(lib/legacyGdbLink.js): 한 번 골라 두면 '다시 읽기' 단추로 그 파일을 새로 읽는다.
  const [gdbLink, setGdbLink] = useState(null);
  const [gdbReadAt, setGdbReadAt] = useState('');
  useEffect(() => {
    let alive = true;
    loadGdbLink().then((h) => { if (alive) setGdbLink(h); });
    return () => { alive = false; };
  }, []);
  const connectGdb = async () => {
    setImportError('');
    try {
      const h = await pickGdbLink();
      if (!h) return;
      setGdbLink(h);
      await rereadGdb(h);
    } catch (err) {
      setImportError('파일을 연결하지 못했습니다: ' + err.message);
    }
  };
  const rereadGdb = async (handle = gdbLink) => {
    if (!handle) return;
    setImportError('');
    setImportNotice('');
    try {
      const file = await readGdbLink(handle);
      if (await importFromFile(file)) setGdbReadAt(new Date().toLocaleTimeString());
    } catch (err) {
      setImportError(err.message);
    }
  };
  const disconnectGdb = async () => {
    await clearGdbLink();
    setGdbLink(null);
    setGdbReadAt('');
  };

  // 파일 하나를 읽어 가져온다(확인 창을 거친다). 가져왔으면 true.
  const importFromFile = async (file) => {
    setImportError('');
    setImportNotice('');
    try {
      // 기존 프로그램 데이터 파일(Tradetax.gdb)을 바로 읽는다. 예전에 파이썬 스크립트로 만든 .json도 받는다.
      const parsed = /\.gdb$/i.test(file.name)
        ? parseLegacyImportData(readTradetaxGdb(await file.arrayBuffer(), file.name))
        : parseLegacyImportFile(await file.text());
      const state = useStore.getState();
      const s = summarizeImport(parsed, state.transactions, state.companies);

      const lines = [
        `${file.name} 을(를) 가져옵니다.`,
        '',
        `거래명세서 ${s.total.toLocaleString()}건 (품목 ${s.items.toLocaleString()}줄)`,
        `  · 새로 추가: ${s.added.toLocaleString()}건`,
        `  · 이미 있어서 기존 프로그램 내용으로 다시 덮어씀: ${s.overwritten.toLocaleString()}건 (앱에서 고친 것도 원래대로 돌아감)`,
        s.minYear ? `  · 기간: ${s.minYear}년 ~ ${s.maxYear}년` : '',
        '',
        s.newCompanies > 0
          ? `거래처 ${s.newCompanies}곳이 새로 추가됩니다 (기존 거래처 정보는 그대로 둡니다).`
          : '새로 추가할 거래처는 없습니다.',
        '',
        '진행할까요?',
      ].filter(Boolean);
      if (!window.confirm(lines.join('\n'))) return false;

      importTransactions(parsed.transactions);
      if (s.newCompanies > 0) {
        // 업체목록.xls와 연동 중이면 새로 들어온 거래처는 그 파일에 아직 없으므로 저절로 '저장 안 된 변경'이 된다
        // (store.isCompaniesDirty — 마지막으로 맞춘 목록과 비교).
        setCompanies(mergeCompanies(state.companies, parsed.companies));
      }
      setImportNotice(
        `거래명세서 ${s.total.toLocaleString()}건을 가져왔습니다` +
        (s.newCompanies > 0 ? `, 거래처 ${s.newCompanies}곳 추가.` : '.')
      );
      return true;
    } catch (err) {
      setImportError('가져오기에 실패했습니다: ' + err.message);
      return false;
    }
  };

  // 컬럼 필터는 여기서 들고 있다 — 출력은 화면에 보이는 줄(필터 결과)만 찍는다.
  // 다른 명세서를 고르면 필터는 저절로 비워진다.
  const [itemFilters, setItemFilters] = useItemFilters(selectedTx?.id);
  const itemsFiltered = isFilterActive(itemFilters);
  const allItems = selectedTx?.items;
  const printItems = !allItems ? [] : (itemsFiltered
    ? filterItems(allItems, itemFilters).map((r) => r.item)
    : allItems);

  const handlePrint = () => {
    if (!selectedTx) return;
    const opened = openPrintPreview(printRef.current, {
      title: `거래명세서_${selectedTx.companyName}_${selectedTx.year}년${selectedTx.month}월`,
      note: itemsFiltered ? `필터 적용 — ${allItems.length}줄 중 ${printItems.length}줄만 출력` : '',
    });
    if (!opened) alert('미리보기 창이 브라우저에 의해 차단되었습니다. 주소창의 팝업 차단을 허용한 뒤 다시 눌러주세요.');
  };


  const setItems = (items) => {
    if (!selectedTx) return;
    setSelectedTx({ ...selectedTx, items });
  };

  const handleItemChange = (index, field, value) => {
    if (!selectedTx) return;
    setItems(applyItemChange(selectedTx.items, index, field, value));
  };

  const addItem = () => {
    if (!selectedTx) return;
    setItems([...selectedTx.items, createItemForFilters(itemFilters)]);
  };

  const deleteItem = (index) => {
    if (!selectedTx) return;
    const newItems = [...selectedTx.items];
    newItems.splice(index, 1);
    setItems(newItems);
  };

  // 장마다 쓴 제목. 묶음 전체를 열었으면 장마다, 한 장을 열었으면 그 장 하나(+ 12줄을 넘겨 늘어난 장).
  // 장마다 쓴 작성일자(비우면 명세서 작성일자)·장 번호(비우면 순서)도 같은 방식으로 든다.
  const { titles: editTitles, dates: editDates, labels: editLabels } = pageFieldsOf(selectedTx);
  const setEditTitles = (titles) => setSelectedTx({ ...selectedTx, pageTitles: titles });
  const setEditDates = (dates) => setSelectedTx({ ...selectedTx, pageDates: dates });
  const setEditLabels = (labels) => setSelectedTx({ ...selectedTx, pageLabels: labels });
  // 한 장만 열었을 때 그 장이 묶음의 몇 번째 장인지, 1장 제목(비워 둔 장이 따라갈 제목).
  const openedMembers = selectedTx && !selectedTx.groupView ? (membersByKey.get(groupKeyOf(selectedTx)) || []) : [];
  const openedPageNo = openedMembers.length > 1 ? openedMembers.findIndex((m) => m.id === selectedTx.id) + 1 : 1;

  // 저장한 뒤 화면에 둘 것: 묶음 전체를 열어 고쳤거나 한 장이 여러 장으로 늘었으면 묶음 전체, 아니면 저장한 그 장.
  const openAfterSave = ({ savedIds, groupId }, preferGroup) => {
    const state = useStore.getState();
    const members = state.transactions.filter((t) => groupKeyOf(t) === groupId)
      .sort((a, b) => (a.page || 1) - (b.page || 1));
    if ((preferGroup || savedIds.length > 1) && members.length > 1) setSelectedTx(buildGroupView(members));
    else setSelectedTx(state.transactions.find((t) => t.id === savedIds[0]) || null);
  };

  // 열어 둔 명세서가 그 뒤 다른 곳(다른 창, 기존 프로그램 데이터 다시 읽기 등)에서 바뀌었는지: 열 때의 저장 내용과
  // 지금 저장된 내용을 비교한다. 같은 명세서를 두 곳에서 고쳐 한쪽 수정이 조용히 사라지는 것을 막는다.
  const savedSignature = (tx) => {
    if (!tx) return '';
    const all = useStore.getState().transactions;
    const key = tx.groupView || (tx.groupId ? null : String(tx.id));
    const members = key ? all.filter((t) => groupKeyOf(t) === key) : all.filter((t) => t.id === tx.id);
    return JSON.stringify(members.sort((a, b) => (a.page || 1) - (b.page || 1)));
  };
  const baselineRef = useRef({ id: null, sig: '' });
  useEffect(() => {
    baselineRef.current = { id: selectedTx?.id ?? null, sig: savedSignature(selectedTx) };
    // 다른 명세서를 열었을 때만(같은 명세서를 고치는 동안은 그대로)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTx?.id]);
  const changedElsewhere = () => baselineRef.current.id === selectedTx?.id && baselineRef.current.sig !== savedSignature(selectedTx);

  // 저장한 뒤 아무것도 고치지 않고 다시 저장을 누르면 한 번 묻는다(저장됐는지 헷갈려 여러 번 누르는 경우).
  // 저장 직후 다시 열린 명세서의 화면 내용(보이는 줄·제목·날짜·공급자·공급받는자·비고 설정·필터)을 기억해 두고 비교한다.
  const contentSig = () => {
    if (!selectedTx) return '';
    const snap = { ...snapshotForSave() };
    delete snap.at;
    return JSON.stringify({
      items: printItems, titles: editTitles, dates: editDates, labels: editLabels, date: selectedTx.date,
      supplierId: selectedTx.supplierId, receiverId: selectedTx.receiverId,
      receiverOverride: selectedTx.receiverOverride, supplierOverride: selectedTx.supplierOverride,
      snap, filters: filtersKey(itemFilters),
    });
  };
  const justSavedRef = useRef(null);   // { pending: true } → 저장 직후 첫 화면에서 { id, sig }
  useEffect(() => {
    if (justSavedRef.current?.pending) justSavedRef.current = { id: selectedTx?.id ?? null, sig: contentSig() };
  });
  const unchangedSinceSave = () => {
    const last = justSavedRef.current;
    return Boolean(last && !last.pending && last.id === (selectedTx?.id ?? null) && last.sig === contentSig());
  };
  const confirmResave = (question) => !unchangedSinceSave()
    || window.confirm(`방금 저장된 내역입니다.
저장한 뒤 수정된 내용이 없습니다.

${question}`);

  const handleSave = () => {
    if (!selectedTx) return;
    if (!confirmResave(itemsFiltered ? '그래도 새 명세서로 하나 더 저장할까요?' : '그래도 다시 저장할까요?')) return;
    const statement = {
      ...selectedTx, pageTitles: editTitles, pageDates: editDates, pageLabels: editLabels, snapshot: snapshotForSave(),
    };

    if (!itemsFiltered) {
      // 필터가 없으면 이 명세서를 그대로 갱신한다. 12줄이 넘으면 장마다 나눠 저장한다(store.saveStatement).
      //  - 묶음 전체를 열었으면 그 묶음의 장들을 통째로 갈아 끼운다
      //  - 한 장을 열었으면 그 장만(넘친 줄은 바로 뒤에 새 장으로), 예전 기록 하나면 그 기록을 장으로 나눈다
      if (changedElsewhere() && !window.confirm(
        '이 명세서를 연 뒤에 다른 곳(다른 창이나 기존 프로그램 데이터 다시 읽기)에서 이 명세서가 바뀌었습니다.\n'
        + '지금 화면의 내용으로 저장하면 그쪽에서 바꾼 내용은 덮어써집니다(변경 기록에는 남습니다).\n\n'
        + '그래도 저장할까요? [취소]: 저장하지 않음 — 다시 열면 바뀐 내용이 보입니다. \'전체 따로 저장\'으로 따로 남길 수도 있습니다.')) return;
      const target = selectedTx.groupView
        ? { kind: 'group', key: selectedTx.groupView }
        : selectedTx.groupId ? { kind: 'page', id: selectedTx.id } : { kind: 'group', key: String(selectedTx.id) };
      const result = saveStatement(statement, target);
      justSavedRef.current = { pending: true };
      setPartiesDirty(false);
      openAfterSave(result, Boolean(selectedTx.groupView));
      // 방금 저장한 것이 새 기준(다음 저장 때 비교)
      setTimeout(() => {
        const sel = useStore.getState().transactions.find((t) => t.id === result.savedIds[0]);
        const base = selectedTx.groupView ? { groupView: result.groupId, id: `group:${result.groupId}` } : sel;
        baselineRef.current = { id: base?.id ?? null, sig: savedSignature(base) };
      }, 0);
      announceSave('저장되었습니다', result.savedIds.length > 1
        ? `모든 장(${result.savedIds.length}장)을 저장했습니다.`
        : '수정된 내용이 안전하게 저장되었습니다.');
      return;
    }

    // 필터가 걸려 있으면 "지금 출력되는 상태"(보이는 줄, 정렬·이동·합치기한 순서 그대로)만 따로 저장한다.
    // 원래 명세서에 덮어쓰면 숨긴 줄이 지워지므로 원본은 건드리지 않고 새 명세서로 남긴다.
    // 다시 저장해도 언제나 또 하나의 새 명세서가 된다(이미 저장된 명세서는 바꾸지 않는다).
    const result = saveStatement({ ...statement, items: printItems, viewKey: filtersKey(itemFilters) }, { kind: 'new' });
    justSavedRef.current = { pending: true };
    setPartiesDirty(false);
    // 저장된 상태를 바로 열어 보여준다. 다른 명세서가 선택되므로 필터는 저절로 풀린다.
    openAfterSave(result, true);
    announceSave('저장되었습니다', `필터 상태 그대로 ${printItems.length}줄을 새 명세서로 저장했습니다${result.savedIds.length > 1 ? ` (${result.savedIds.length}장)` : ''}. (원래 명세서 ${allItems.length}줄은 그대로 남아 있습니다)`);
  };

  // 전체 따로 저장: 지금 고친 내용(필터가 걸려 있으면 보이는 줄만)을 원래 명세서와 별개인 새 명세서로 저장한다.
  // 원래 명세서는 고친 것이 저장되지 않은 채 그대로 남는다. 새 명세서 작성에서 같은 달·같은 거래처로 다시 저장해도
  // 이 사본이 덮어써지지 않는다(store/statementPages의 'copy'). 따로 저장한 것은 장 번호를 남기지 않는다.
  const handleSaveCopy = () => {
    if (!selectedTx) return;
    if (!confirmResave('그래도 따로 하나 더 저장할까요?')) return;
    const result = saveStatement({
      ...selectedTx, pageTitles: editTitles, pageDates: editDates, items: printItems, snapshot: snapshotForSave(),
    }, { kind: 'copy' });
    justSavedRef.current = { pending: true };
    setPartiesDirty(false);
    openAfterSave(result, true);
    announceSave('따로 저장했습니다', `${printItems.length}줄을 원래 명세서와 별개인 새 명세서로 저장했습니다${result.savedIds.length > 1 ? ` (${result.savedIds.length}장)` : ''}. 원래 명세서는 그대로입니다.`);
  };

  // 지금 열린 명세서의 저장된 장들(장 순서대로). 묶음 보기면 그 묶음, 기록 하나면 그 기록.
  const storedMembers = () => {
    if (!selectedTx) return [];
    const all = useStore.getState().transactions;
    if (selectedTx.groupView) {
      return all.filter((t) => groupKeyOf(t) === selectedTx.groupView).sort((a, b) => (a.page || 1) - (b.page || 1));
    }
    return all.filter((t) => t.id === selectedTx.id);
  };

  // 이 장 저장: 창에 보이는 그 장(장 머리 줄 아래 12줄)만 저장된 그 장에 덮어쓴다. 다른 장은 저장된 그대로이고,
  // 다른 장에 고친 것은 창에 저장 전 상태로 남는다. 장 번호·제목·작성일자도 그 장 머리 줄에 쓴 대로.
  const handleSavePage = (page, rows) => {
    if (!selectedTx) return;
    const label = String(editLabels[page - 1] || '').trim() || String(page);
    if (itemsFiltered) {
      window.alert('필터가 걸려 있으면 장 하나만 바꿔 저장할 수 없습니다(숨긴 줄이 그 장에서 빠집니다).\n'
        + '필터를 풀고 저장하거나, \'이 장 따로 저장\'으로 새 명세서로 남기세요.');
      return;
    }
    const members = storedMembers();
    const target = members[page - 1];
    if (!target) {
      window.alert(`${label}장은 아직 저장되지 않은 새 장입니다. '전체 저장'으로 저장하세요.`);
      return;
    }
    // 창의 장은 12줄씩 끊어 보인다. 다른 장에서 줄을 넣거나 지우면 장 사이의 줄이 밀려서, 이 장만 저장하면 줄이
    // 겹치거나 빠진다(줄 수만으로는 알 수 없다). 그래서 다른 장들의 줄이 저장된 것과 똑같을 때만 이 장만 저장한다.
    const rowsOf = (list) => JSON.stringify(list.flatMap((m) => m.items || []));
    const viewBefore = selectedTx.items.slice(0, (page - 1) * PRINT_ROWS_PER_PAGE);
    const viewAfter = selectedTx.items.slice(page * PRINT_ROWS_PER_PAGE);
    if (JSON.stringify(viewBefore) !== rowsOf(members.slice(0, page - 1))
      || JSON.stringify(viewAfter) !== rowsOf(members.slice(page))) {
      window.alert(`다른 장에도 저장하지 않은 줄 수정이 있어서 ${label}장만 저장할 수 없습니다.\n`
        + '(다른 장에서 줄을 넣거나 지우면 장마다 12줄씩 끊긴 줄이 밀려, 이 장만 저장하면 줄이 겹치거나 빠집니다)\n\n'
        + '\'전체 저장\'으로 모든 장을 저장하세요.');
      return;
    }
    if (changedElsewhere() && !window.confirm('이 명세서를 연 뒤에 다른 곳에서 이 명세서가 바뀌었습니다.\n'
      + '이 장을 지금 화면의 내용으로 저장할까요? (그 장의 바뀐 내용은 덮어써집니다. 변경 기록에는 남습니다)')) return;
    const pageDate = effectiveDate(editDates, page - 1, selectedTx.date);
    const same = JSON.stringify(target.items || []) === JSON.stringify(rows)
      && String(target.title || '') === String(editTitles[page - 1] || '')
      && String(target.pageLabel || '') === String(editLabels[page - 1] || '').trim()
      && String(target.date || '') === pageDate;
    if (same && !window.confirm(`${label}장은 저장된 내용과 같습니다(바뀐 것이 없습니다).\n그래도 다시 저장할까요?`)) return;
    saveStatement({
      ...selectedTx,
      items: rows,
      date: pageDate,
      pageTitles: [editTitles[page - 1] || ''],
      pageDates: [],
      pageLabels: [editLabels[page - 1] || ''],
      snapshot: snapshotForSave(),
    }, { kind: 'page', id: target.id });
    setKeepOpenSeq(useStore.getState().lastSaved?.seq || 0);
    setTimeout(() => { baselineRef.current = { id: selectedTx.id, sig: savedSignature(selectedTx) }; }, 0);
    announceSave('저장되었습니다', `${label}장만 저장했습니다(${rows.length}줄). 다른 장은 저장된 그대로입니다.`);
  };

  // 이 장 따로 저장: 그 장(필터가 걸려 있으면 보이는 줄)을 장 번호 없이 한 장짜리 새 명세서로. 원래 명세서는 그대로.
  const handleSavePageApart = (page, rows) => {
    if (!selectedTx || !rows.length) return;
    const title = effectiveTitle(editTitles, page - 1)
      || (openedPageNo > 1 ? String(openedMembers[0]?.title || '').trim() : '');
    saveStatement({
      ...selectedTx,
      items: rows,
      date: effectiveDate(editDates, page - 1, selectedTx.date),
      pageTitles: [title],
      pageDates: [],
      pageLabels: [],
      viewKey: filtersKey(itemFilters),
      snapshot: snapshotForSave(),
    }, { kind: 'copy' });
    announceSave('따로 저장했습니다', `${page}번째 장(${rows.length}줄)을 장 번호 없이 새 명세서로 저장했습니다. 원래 명세서는 그대로입니다.`);
  };

  // 창 닫기: 저장하지 않은 수정이 있으면 묻는다. 저장된 것과 비교한다(줄, 장마다의 제목·작성일자·장 번호,
  // 공급자·공급받는자·비고 설정을 바꿨는지).
  const viewSig = (tx) => {
    if (!tx) return '';
    const f = pageFieldsOf(tx);
    const n = Math.max(f.titles.length, f.dates.length, f.labels.length,
      Math.ceil((tx.items || []).length / PRINT_ROWS_PER_PAGE), 1);
    const at = (list, i) => String(list[i] || '').trim();
    return JSON.stringify({
      items: tx.items || [],
      pages: Array.from({ length: n }, (_, i) => [at(f.titles, i), effectiveDate(f.dates, i, tx.date), at(f.labels, i)]),
    });
  };
  const closeTx = () => {
    if (!selectedTx) return;
    const members = storedMembers();
    const stored = !members.length ? null : (selectedTx.groupView ? buildGroupView(members) : members[0]);
    const dirty = partiesDirty || viewSig(selectedTx) !== viewSig(stored);
    if (dirty && !window.confirm('저장하지 않은 수정이 있습니다.\n'
      + '닫으면 이 창에서 고친 내용은 사라집니다(저장된 명세서는 그대로). 닫을까요?')) return;
    setSelectedTx(null);
  };

  return (
    <div>
      <div className="header">
        <h1>저장된 내역 관리</h1>
      </div>

      {/* 위쪽 도구: 늘 쓰는 것은 '엑셀 연결' 하나만 앞에 둔다. 가끔 쓰는 백업 파일·기존 프로그램 데이터·
          엑셀 한 번 내려받기·연결 해제는 오른쪽 구석의 '백업·가져오기'를 펼쳐서 쓴다(헷갈리지 않게). */}
      <div className="history-tools">
        <div className="history-tools__main">
          {excelBackup.state === 'unsupported' && (
            <span className="history-tools__hint">이 브라우저는 엑셀 연결을 지원하지 않습니다 (Chrome 또는 Edge에서 여세요). 엑셀 파일은 '백업·가져오기'에서 내려받을 수 있습니다.</span>
          )}
          {excelBackup.state === 'checking' && (
            <span className="history-tools__hint">엑셀 연결 확인 중…</span>
          )}
          {excelBackup.state === 'disconnected' && (
            <>
              <button className="btn btn-primary" onClick={() => runExcel(connectExistingExcel)}>
                <FileSpreadsheet size={16} /> 엑셀 연결
              </button>
              <span className="history-tools__hint">
                <b>연결된 엑셀 파일 없음</b> · 쓰던 엑셀 파일(백업용으로 쓰던 파일)을 골라 연결하면, 내역을 저장할 때마다 그 파일이 자동으로 최신이 됩니다.
                처음이면 오른쪽 <b>백업·가져오기 → 새 엑셀 파일 만들어 연결</b>.
              </span>
            </>
          )}
          {excelBackup.state === 'needs-permission' && (
            <>
              <button className="btn btn-warning" data-file-reconnect onClick={() => runExcel(reconnectExcelBackup)}>
                <RefreshCw size={16} /> 엑셀 연결 다시 켜기
              </button>
              <span className="history-tools__hint history-tools__hint--warn">
                <b>{excelBackup.fileName}</b> 연결은 그대로인데, 크롬이 파일 쓰기 허락을 거뒀습니다(크롬을 다시 켜거나 오래 쓰지 않으면 이렇게 됩니다).
                단추를 누르고 크롬 창에서 <b>'모든 방문에서 허용'</b>을 고르면 다음부터는 계속 연결됩니다.
              </span>
            </>
          )}
          {excelBackup.state === 'connected' && (
            <>
              <button className="btn btn-connected" onClick={() => runExcel(writeExcelNow)}
                title="누르면 지금 바로 엑셀 파일에 저장합니다">
                <CheckCircle2 size={16} /> 엑셀 연결됨
              </button>
              <span className="excel-link-file" title="이 파일에 저장된 내역이 자동으로 저장됩니다">
                <FileSpreadsheet size={15} /> {excelBackup.fileName}
              </span>
              <span className="history-tools__hint">
                저장할 때마다 자동 갱신{excelBackup.busy ? ' · 저장하는 중…' : excelBackup.savedAt ? ` · 마지막 저장 ${excelBackup.savedAt}` : ''}
              </span>
            </>
          )}

          <details className="history-tools__more" ref={toolsMoreRef}>
            <summary><Settings size={15} /> 백업·가져오기</summary>
            <div className="history-tools__panel">
              <div className="history-tools__section">
                <h4>백업 파일</h4>
                <p>저장된 내역·거래처·공급자를 그대로 담은 파일입니다. 다른 PC로 옮기거나 되살릴 때 씁니다.</p>
                <div className="history-tools__row">
                  <button className="btn" onClick={() => runJson(async () => downloadBackup())}>
                    <Download size={16} /> 백업 파일 만들기
                  </button>
                  <button className="btn" onClick={() => restoreInputRef.current?.click()}>
                    <Upload size={16} /> 백업 파일 불러오기
                  </button>
                  <input ref={restoreInputRef} type="file" accept="application/json,.json" onChange={handleRestoreFile} style={{ display: 'none' }} />
                </div>
                {/* 예전에 '자동 백업 파일'을 연결해 둔 경우만 보인다(새로 연결하는 단추는 두지 않는다). */}
                {(jsonBackup.state === 'connected' || jsonBackup.state === 'needs-permission') && (
                  <div className="history-tools__row">
                    <span className="history-tools__hint">
                      자동 백업 파일: <b>{jsonBackup.fileName}</b>
                      {jsonBackup.state === 'connected'
                        ? (jsonBackup.savedAt ? ` · 마지막 ${jsonBackup.savedAt}` : '')
                        : ' · 쓰기 허락이 꺼져 있음'}
                    </span>
                    {jsonBackup.state === 'needs-permission' && (
                      <button className="btn" onClick={() => runJson(reconnectJsonBackup)}><RefreshCw size={14} /> 다시 켜기</button>
                    )}
                    <button className="btn" onClick={() => runJson(disconnectJsonBackup)}><Unlink size={14} /> 해제</button>
                  </div>
                )}
              </div>

              <div className="history-tools__section">
                <h4>기존 프로그램 데이터 (Tradetax.gdb)</h4>
                <p>예전 거래명세서(제목 포함)를 가져옵니다. 이미 있는 것은 기존 프로그램 내용으로 다시 덮어쓰고, 앱에서 쓴 명세서는 그대로 둡니다.</p>
                <div className="history-tools__row">
                  {isGdbLinkSupported() && (gdbLink ? (
                    <>
                      <button className="btn" onClick={() => rereadGdb()}>
                        <RefreshCw size={16} /> 다시 읽기
                      </button>
                      <span className="history-tools__hint">
                        연결된 파일: <b>{gdbLink.name}</b>{gdbReadAt && ` · ${gdbReadAt}에 읽음`}
                      </span>
                      <button className="btn" onClick={connectGdb}><Link2 size={14} /> 다른 파일</button>
                      <button className="btn" onClick={disconnectGdb}><Unlink size={14} /> 연결 해제</button>
                    </>
                  ) : (
                    <button className="btn" onClick={connectGdb}
                      title="한 번 골라 연결해 두면 다음부터는 '다시 읽기'로 바로 가져옵니다">
                      <Link2 size={16} /> 파일 연결해서 가져오기
                    </button>
                  ))}
                  <button className="btn" onClick={() => importInputRef.current?.click()}
                    title="연결하지 않고 파일을 한 번 골라 가져옵니다 (.gdb 또는 예전에 만든 .json)">
                    <DatabaseBackup size={16} /> 한 번만 가져오기
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".gdb,.GDB,application/json,.json"
                    onChange={handleImportFile}
                    style={{ display: 'none' }}
                  />
                </div>
              </div>

              <div className="history-tools__section">
                <h4>엑셀</h4>
                <div className="history-tools__row">
                  <button className="btn" onClick={handleExportExcel} title="연결과 상관없이 지금 내용을 엑셀 파일로 한 번 내려받습니다 (보기 전용)">
                    <FileSpreadsheet size={16} /> 엑셀 파일로 한 번 내려받기
                  </button>
                  {excelBackup.state !== 'unsupported' && (
                    <>
                      <button className="btn" onClick={() => runExcel(connectExistingExcel)}
                        title="이미 있는 엑셀 파일을 골라 연결합니다 (앱이 만든 파일이 아니면 먼저 묻습니다)">
                        <Link2 size={14} /> {excelBackup.state === 'disconnected' ? '쓰던 엑셀 파일 연결' : '다른 엑셀 파일로 연결'}
                      </button>
                      <button className="btn" onClick={() => runExcel(connectExcelBackup)}
                        title="저장할 곳과 이름을 정해 새 엑셀 파일을 만들고 연결합니다">
                        <FileSpreadsheet size={14} /> 새 엑셀 파일 만들어 연결
                      </button>
                    </>
                  )}
                  {excelBackup.state !== 'unsupported' && excelBackup.state !== 'disconnected' && excelBackup.state !== 'checking' && (
                    <button className="btn" onClick={() => runExcel(disconnectExcelBackup)}><Unlink size={14} /> 엑셀 연결 해제</button>
                  )}
                </div>
              </div>
            </div>
          </details>
        </div>

        {(excelError || excelBackup.error) && (
          <span className="history-tools__msg history-tools__msg--error">
            {excelError || excelBackup.error}
            {excelBackup.blocked && (
              <button className="btn" style={{ marginLeft: '0.5rem', padding: '0.1rem 0.5rem' }}
                onClick={() => window.confirm(`엑셀 파일의 ${excelBackup.blocked.before}건이 지금 앱 내용(${excelBackup.blocked.now}건)으로 바뀝니다. 정말 덮어쓸까요?`) && runExcel(() => writeExcelNow({ force: true }))}>
                그래도 덮어쓰기
              </button>
            )}
          </span>
        )}
        {(jsonError || jsonBackup.error) && (
          <span className="history-tools__msg history-tools__msg--error">
            {jsonError || jsonBackup.error}
            {jsonBackup.blocked && (
              <button className="btn" style={{ marginLeft: '0.5rem', padding: '0.1rem 0.5rem' }}
                onClick={() => window.confirm(`자동 백업 파일의 ${jsonBackup.blocked.before}건이 지금 앱 내용(${jsonBackup.blocked.now}건)으로 바뀝니다. 정말 덮어쓸까요?`) && runJson(() => writeJsonNow({ force: true }))}>
                그래도 덮어쓰기
              </button>
            )}
          </span>
        )}
        {importError && <span className="history-tools__msg history-tools__msg--error">{importError}</span>}
        {importNotice && <span className="history-tools__msg history-tools__msg--ok">{importNotice}</span>}
      </div>

      {/* 세로로 긴 화면을 기준으로 목록 -> 편집 순으로 쌓는다. 목록은 접을 수 있어서
          내역을 고른 뒤에는 편집 영역만 남길 수 있다. */}
      <div>
        <CollapsibleCard
          title="저장된 거래명세서 목록"
          count={transactionsLoaded ? `${transactions.length.toLocaleString()}건` : null}
        >
          {/* 기존 프로그램 '거래명세서 발행' 목록 화면을 따른다: 위에 조회 조건, 아래에 촘촘한 목록. */}
          {transactions.length > 0 && (
            <div className="history-filters">
              <div className="history-filters__row">
                <select className="input-field" style={{ width: '6.5rem' }} title="연도"
                  value={period ? period.year : '__custom'}
                  onChange={(e) => setPeriod(e.target.value === '__custom' ? '' : e.target.value, 0)}>
                  <option value="">전체 연도</option>
                  {yearOptions.map((y) => <option key={y} value={y}>{y}년</option>)}
                  {!period && <option value="__custom">직접 입력</option>}
                </select>
                <select className="input-field" style={{ width: '9.5rem' }} title="분기"
                  disabled={!period || !period.year}
                  value={period ? period.quarter : 0}
                  onChange={(e) => setPeriod(period.year, Number(e.target.value))}>
                  <option value={0}>전체 분기</option>
                  {[1, 2, 3, 4].map((q) => (
                    <option key={q} value={q}>{q}/4 분기 ({pad2(q * 3 - 2)}~{pad2(q * 3)}월)</option>
                  ))}
                </select>
                <span className="history-filters__range">
                  <input className="input-field" placeholder="26/01/01" value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)} />
                  <span>~</span>
                  <input className="input-field" placeholder="26/12/31" value={toDate}
                    onChange={(e) => setToDate(e.target.value)} />
                </span>
              </div>
              <div className="history-filters__row">
                <select className="input-field" style={{ flex: '0 0 auto', width: 'auto' }}
                  value={searchScope} onChange={(e) => setSearchScope(e.target.value)}
                  title="검색어를 어디에서 찾을지">
                  <option value="all">상호·제목·내용</option>
                  <option value="name">상호</option>
                  <option value="text">제목·내용</option>
                </select>
                <input className="input-field" style={{ flex: '1 1 7rem', minWidth: 0 }} type="search"
                  placeholder={{ all: '상호·제목·품목 검색', name: '상호 검색', text: '제목·품목·규격 검색' }[searchScope]}
                  title={{
                    all: '상호명, 장 제목, 품목·규격 중 어디에든 들어 있으면 찾습니다',
                    name: '상호명에 들어 있으면 찾습니다',
                    text: '장 제목이나 품목·규격(합친 줄의 원본 포함)에 들어 있으면 찾습니다',
                  }[searchScope]}
                  value={companySearch}
                  onChange={(e) => setCompanySearch(e.target.value)} />
                <select className="input-field" style={{ flex: '1 1 12rem', minWidth: 0 }}
                  value={activeCompany} onChange={(e) => setCompanyFilter(e.target.value)}>
                  <option value="">
                    {filterActive && (fromKey || toKey || searchKey) ? '조건에 맞는 거래처' : '전체 거래처'} ({companyOptions.length}곳)
                  </option>
                  {companyOptions.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
                <label className="history-filters__label" title="고르지 않으면(저장 순서) 저장한 순서대로 보입니다">정렬</label>
                <select className="input-field" style={{ width: '6.5rem' }} value={sortKey} onChange={(e) => setSortKey(e.target.value)}>
                  <option value="">저장 순서</option>
                  <option value="date">작성일자</option>
                  <option value="name">상호명</option>
                  <option value="amount">금액</option>
                </select>
                <label className="history-filters__check">
                  <input type="checkbox" checked={sortDesc} onChange={(e) => setSortDesc(e.target.checked)} /> 내림차순
                </label>
                <strong className="history-filters__count">{filtered.length.toLocaleString()}건</strong>
                {filterActive && (
                  <button className="btn" style={{ padding: '0.2rem 0.5rem', fontSize: '0.8125rem' }} onClick={resetFilters}>초기화</button>
                )}
              </div>
              {fromKey && toKey && fromKey > toKey && (
                <p style={{ margin: 0, fontSize: '0.8125rem', color: '#dc2626' }}>시작일이 종료일보다 뒤입니다.</p>
              )}
            </div>
          )}

          {!transactionsLoaded ? (
            <p style={{ color: 'gray' }}>저장된 내역을 불러오는 중입니다...</p>
          ) : transactions.length === 0 ? (
            <p style={{ color: 'gray' }}>저장된 내역이 없습니다.</p>
          ) : (
            <>
              <div className="history-list">
                <table className="data-table history-table">
                  <thead>
                    <tr>
                      <th style={{ width: '5.6rem' }}>작성일자</th>
                      <th>내용</th>
                      <th style={{ width: '24%' }}>상호명</th>
                      <th className="num" style={{ width: '5.6rem' }}>금액</th>
                      <th className="num" style={{ width: '4.2rem' }}>세액</th>
                      <th className="num" style={{ width: '5.6rem' }}>합계</th>
                      <th style={{ width: '2rem' }} title="삭제" />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, VISIBLE_LIMIT).map((r) => {
                      const title = titleOf(r.tx);
                      const no = pageNoOf(r.tx);
                      const isOpen = selectedTx && (selectedTx.id === r.tx.id || selectedTx.groupView === groupKeyOf(r.tx));
                      return (
                        <tr key={r.tx.id} onClick={() => openTx(r.tx)} className={isOpen ? 'is-selected' : undefined}
                          title={no && no.of > 1 ? `전체 ${no.of}장인 명세서 — 누르면 모든 장이 열리고 이 장으로 갑니다` : undefined}>
                          <td>{fmtDate(r.dateKey, r.tx.date)}</td>
                          <td title={title ? `${title} — ${r.summary}` : r.summary}>
                            {no && <span className="history-pages-badge">{no.text}</span>}
                            {title && <strong>{title}</strong>}
                            {title ? <span className="history-summary-sub">{r.summary}</span> : r.summary}
                          </td>
                          <td title={r.name !== r.tx.companyName ? `엑셀 이름: ${r.tx.companyName}` : r.name}>{r.name}</td>
                          <td className="num">{won(r.supply)}</td>
                          <td className="num">{r.tax ? won(r.tax) : ''}</td>
                          <td className="num">{won(r.total)}</td>
                          <td style={{ textAlign: 'center', padding: 0 }}>
                            <button className="btn" title={no && no.of > 1 ? '이 장만 삭제' : '삭제'}
                              style={{ padding: '2px', color: 'red', border: 'none', background: 'none' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                const what = no && no.of > 1 ? `의 ${no.text}만` : '';
                                if (!window.confirm(`${fmtDate(r.dateKey, r.tx.date)} ${r.name} 명세서${what} 삭제할까요?`)) return;
                                deleteTransaction(r.tx.id);
                              }}>
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {filtered.length > VISIBLE_LIMIT && (
                <p style={{ margin: '0.375rem 0 0', fontSize: '0.75rem', color: '#64748b' }}>
                  {filtered.length.toLocaleString()}건 중 {VISIBLE_LIMIT}건만 표시합니다. 연도·분기나 거래처로 좁혀주세요.
                  (아래 합계는 조회된 {filtered.length.toLocaleString()}건 전체 기준)
                </p>
              )}
            </>
          )}
        </CollapsibleCard>

        {/* 명세서를 누르면 창으로 열린다(목록 위에 뜸). 닫을 때 저장하지 않은 수정이 있으면 묻는다. */}
        {selectedTx && (
          <div className="tx-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) closeTx(); }}>
            <div className="tx-modal__panel" role="dialog" aria-modal="true">
              <div className="tx-modal__head">
                <span className="tx-modal__title">
                  {selectedTx.companyName} 명세서
                  {selectedTx.groupView && <span className="history-pages-badge">전체 {editTitles.length}장</span>}
                  {openedMembers.length > 1 && <span className="history-pages-badge">{openedPageNo}/{openedMembers.length}장</span>}
                </span>
                <div className="tx-modal__actions">
                  <button className="btn" onClick={addItem}
                    title={itemsFiltered ? '필터 조건에 맞는 값으로 채운 새 줄을 맨 아래에 추가합니다' : undefined}>
                    <Plus size={16} /> 줄 추가
                  </button>
                  <button className="btn" onClick={handleSave}
                    title={itemsFiltered
                      ? '지금 보이는(필터·정렬한) 줄만, 출력할 때와 같은 상태로 새 명세서로 저장합니다. 원래 명세서는 그대로 둡니다'
                      : '모든 장을 저장합니다 (장 하나만 저장하려면 각 장 머리의 \'이 장 저장\')'}>
                    <Save size={16} /> {itemsFiltered ? `전체를 새 명세서로 저장 (${printItems.length}줄)` : '전체 저장'}
                  </button>
                  <button className="btn" onClick={handleSaveCopy}
                    title="모든 장을 원래 명세서와 별개인 새 명세서로 저장합니다(장 번호는 남기지 않음). 원래 명세서는 바뀌지 않습니다">
                    <Copy size={16} /> 전체 따로 저장
                  </button>
                  <button className="btn btn-primary" onClick={handlePrint}
                    title="새 창에서 미리보기 (필터가 걸려 있으면 보이는 줄만 출력)">
                    <Printer size={16} /> 출력/PDF{itemsFiltered ? ` (${printItems.length}줄)` : ''}
                  </button>
                  <button className="btn" onClick={handleStatementExcel}
                    title="이 명세서를 인쇄 양식 모양 그대로 엑셀 파일로 내려받습니다 (지금 출력되는 상태 그대로)">
                    <FileSpreadsheet size={16} /> 엑셀 양식
                  </button>
                  <button className="btn tx-modal__close" onClick={closeTx} title="닫기">
                    <X size={18} />
                  </button>
                </div>
              </div>
              <div className="tx-modal__body" ref={modalBodyRef}>

              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '0.5rem' }}>
                <div className="input-group" style={{ width: '150px', marginBottom: 0 }}>
                  <label className="input-label">출력용 작성일자</label>
                  <input
                    className="input-field"
                    value={selectedTx.date}
                    onChange={e => setSelectedTx({ ...selectedTx, date: e.target.value })}
                    title="모든 장의 작성일자. 장마다 다르게 하려면 각 장 머리 줄의 작성일자에 씁니다"
                  />
                </div>
                <PrintOptions value={txPrintOptions} onChange={setTxPrintOptions} label="이 명세서의 비고" />
              </div>

              {/* 칸 내용은 자동 작성에서만 고친다. 여기서는 누구로 찍을지만 고른다. */}
              <div style={{ marginBottom: '0.75rem' }}>
                {(snapSupplier || snapReceiver) && (
                  <p style={{ margin: '0 0 0.35rem', fontSize: '0.75rem', color: '#64748b' }}>
                    발행할 때 고정된 공급자·공급받는자 정보로 보입니다(거래처·공급자 정보를 나중에 고쳐도 이 명세서는 그대로).
                    다른 곳으로 바꿔 고르면 그 정보로 다시 정해집니다.
                  </p>
                )}
                <PartiesPanel
                  readOnly
                  supplierBase={snapSupplier ? printSupplier : supplier}
                  supplierPatch={snapSupplier ? undefined : selectedTx.supplierOverride?.[supplier.id]}
                  supplierId={supplier.id}
                  onSupplierChange={chooseSupplier}
                  receiverBase={snapReceiver ? printReceiver : receiverBase}
                  receiverPatch={snapReceiver ? undefined : receiverPatch}
                  companies={companies}
                  excelName={selectedTx.companyName}
                  receiverMatch={receiverMatch}
                  onReceiverChoose={chooseReceiver}
                />
              </div>

              <TransactionItemsTable
                items={selectedTx.items}
                onItemChange={handleItemChange}
                onItemsChange={setItems}
                onDeleteItem={deleteItem}
                dateColWidth="46px"
                filters={itemFilters}
                onFiltersChange={setItemFilters}
                pageTitles={editTitles}
                onPageTitlesChange={setEditTitles}
                pageDates={editDates}
                onPageDatesChange={setEditDates}
                pageLabels={editLabels}
                onPageLabelsChange={setEditLabels}
                defaultDate={selectedTx.date}
                firstPageNo={openedPageNo}
                inheritTitle={openedPageNo > 1 ? String(openedMembers[0]?.title || '') : ''}
                renderPageActions={(page, rows) => (
                  <>
                    <button className="btn" disabled={!rows.length} onClick={() => handleSavePage(page, rows)}
                      title="이 장만 저장합니다(저장된 이 장에 덮어씀). 다른 장은 저장된 그대로입니다">
                      <Save size={12} /> 이 장 저장
                    </button>
                    <button className="btn" disabled={!rows.length} onClick={() => handleSavePageApart(page, rows)}
                      title="이 장만 장 번호 없이 한 장짜리 새 명세서로 저장합니다. 원래 명세서는 그대로입니다">
                      <Copy size={12} /> 이 장 따로 저장
                    </button>
                  </>
                )}
                clipboardSource={`${selectedTx.companyName} ${selectedTx.date || ''} 명세서`}
              />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 기존 프로그램 목록 화면 아래의 '매출' 줄처럼, 화면 아래에 붙어서 지금 조회된 목록 전체의
          매출 합계를 보여준다. 목록을 아래로 내려도 계속 보인다. */}
      {transactionsLoaded && transactions.length > 0 && (
        <div className="history-footer">
          <span className="history-footer__title">
            조회 매출 <strong>{filtered.length.toLocaleString()}</strong>건
          </span>
          <span className="history-footer__cell">금액 <b>{won(listTotals.supply)}</b></span>
          <span className="history-footer__cell">세액 <b>{won(listTotals.tax)}</b></span>
          <span className="history-footer__cell history-footer__cell--total">합계 <b>{won(listTotals.total)}</b></span>
        </div>
      )}

      {/* Hidden print template */}
      {selectedTx && (
        <div style={{ position: 'fixed', top: 0, left: '-10000px', opacity: 0, pointerEvents: 'none' }}>
          <TransactionPrintTemplate
            ref={printRef}
            data={printItems}
            supplier={printSupplier}
            receiver={printReceiver}
            date={selectedTx.date}
            pageDates={editDates}
            pageLabels={editLabels}
            printOptions={txPrintOptions}
          />
        </div>
      )}
    </div>
  );
}

export default History;
