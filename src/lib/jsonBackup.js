// 저장된 내역의 JSON 백업 — 브라우저 저장소 밖에 남기는 1차 사본.
//
// 브라우저 저장소(IndexedDB)는 브라우저 데이터를 지우거나 PC를 바꾸면 사라진다. 엑셀 백업은 보기용이라
// 공급자/공급받는자 선택, 명세서별 수정값, 합친 줄의 원본, id 등이 빠져서 되돌릴 수 없다.
// JSON 백업은 앱이 가진 그대로를 담아서, 다른 PC나 브라우저에서도 "JSON에서 복원"으로 똑같이 되살린다.
//
//  · 파일 연결: 내 PC의 .json 파일 하나를 골라 두면, 내역·거래처·공급자가 바뀔 때마다 자동으로 덮어쓴다.
//  · 내려받기: 지금 상태를 .json 파일로 한 번 내려받는다(연결 없이도 됨).
//  · 복원: .json 파일을 골라 앱에 합친다(같은 명세서는 백업 내용으로 덮어씀, 무엇이 바뀌는지 먼저 보여 줌).
import useStore from '../store';
import { createFileBackup } from './fileBackup';
import { loadChangeLog, loadTrash, mergeHistory } from './transactionDb';

export const BACKUP_FORMAT = 'sales-invoice-backup';
export const BACKUP_VERSION = 1;
const HANDLE_KEY = 'transactionJsonHandle';
const WRITE_DELAY_MS = 1500;

// ---------- 내용 만들기 / 읽기 (순수 함수) ----------

// history: { changeLog, trash } — 변경 기록과 휴지통(브라우저 저장소에서 읽은 것). 같은 백업 파일에 함께 담는다.
export function buildBackup(state, now = new Date(), history = {}) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    counts: { transactions: state.transactions.length, companies: state.companies.length, suppliers: state.suppliers.length },
    transactions: state.transactions,
    companies: state.companies,
    suppliers: state.suppliers,
    defaultSupplierId: state.defaultSupplierId,
    receiverAliases: state.receiverAliases || {},
    changeLog: history.changeLog || [],
    trash: history.trash || [],
  };
}

// 변경 기록·휴지통까지 읽어서 백업 내용을 만든다(파일 자동 저장·내려받기 공용).
async function buildFullBackup(state) {
  const [changeLog, trash] = await Promise.all([loadChangeLog().catch(() => []), loadTrash().catch(() => [])]);
  return buildBackup(state, new Date(), { changeLog, trash });
}

export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON 형식이 아닙니다.');
  }
  if (!data || data.format !== BACKUP_FORMAT) {
    throw new Error('이 앱의 JSON 백업 파일이 아닙니다. (기존 프로그램 데이터는 "기존 프로그램 데이터 가져오기"를 쓰세요.)');
  }
  if (data.version > BACKUP_VERSION) {
    throw new Error(`더 새 버전(${data.version})의 앱에서 만든 백업입니다. 앱을 최신으로 받은 뒤 복원하세요.`);
  }
  if (!Array.isArray(data.transactions)) throw new Error('백업에 저장된 내역이 없습니다.');
  return {
    transactions: data.transactions.filter((t) => t && t.id != null),
    companies: Array.isArray(data.companies) ? data.companies : [],
    suppliers: Array.isArray(data.suppliers) ? data.suppliers : [],
    defaultSupplierId: data.defaultSupplierId,
    receiverAliases: data.receiverAliases && typeof data.receiverAliases === 'object' ? data.receiverAliases : {},
    exportedAt: data.exportedAt || '',
    changeLog: Array.isArray(data.changeLog) ? data.changeLog : [],
    trash: Array.isArray(data.trash) ? data.trash : [],
  };
}

// 복원은 앱의 명세서를 절대 바꾸지 않는다. 앱에 없는 명세서는 더하고, 같은 id인데 내용이 다른 명세서는 백업 쪽을
// 새 id의 사본으로 더한다(그래서 예전에 덮어써져 사라진 내용도 백업에 있으면 사본으로 되살아난다). 같으면 그대로.
export function summarizeRestore(backup, state) {
  const byId = new Map(state.transactions.map((t) => [String(t.id), t]));
  let added = 0, conflicts = 0, unchanged = 0;
  backup.transactions.forEach((t) => {
    const cur = byId.get(String(t.id));
    if (!cur) added += 1;
    else if (JSON.stringify(cur) === JSON.stringify(t)) unchanged += 1;
    else conflicts += 1;
  });
  const names = new Set(state.companies.map((c) => c.name));
  const supplierIds = new Set(state.suppliers.map((s) => s.id));
  return {
    added, conflicts, unchanged,
    keptOnlyInApp: state.transactions.length - conflicts - unchanged,
    newCompanies: backup.companies.filter((c) => !names.has(c.name)).length,
    newSuppliers: backup.suppliers.filter((s) => !supplierIds.has(s.id)).length,
  };
}

// 복원 적용. 위 규칙(summarizeRestore). 사본은 묶음(장으로 나눈 명세서)째로 새 id를 받아 원래 묶음과 섞이지 않는다.
// 거래처는 같은 상호가 없을 때만, 공급자는 같은 id가 없을 때만 더한다 — 앱에서 고쳐 둔 내용을 옛 백업으로 덮지 않는다.
const restoreId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
export function applyRestore(backup) {
  const state = useStore.getState();
  const byId = new Map(state.transactions.map((t) => [String(t.id), t]));
  const groupIdMap = new Map();   // 백업의 묶음 열쇠 -> 사본 묶음 열쇠
  backup.transactions.forEach((t) => {
    const cur = byId.get(String(t.id));
    if (!cur) { byId.set(String(t.id), t); return; }
    if (JSON.stringify(cur) === JSON.stringify(t)) return;
    const oldGroup = String(t.groupId || t.id);
    if (!groupIdMap.has(oldGroup)) groupIdMap.set(oldGroup, restoreId());
    const id = restoreId();
    byId.set(id, { ...t, id, groupId: groupIdMap.get(oldGroup), restoredCopyOf: String(t.id) });
  });
  const names = new Set(state.companies.map((c) => c.name));
  const supplierIds = new Set(state.suppliers.map((s) => s.id));
  useStore.setState({
    transactions: [...byId.values()],
    companies: [...state.companies, ...backup.companies.filter((c) => !names.has(c.name))],
    suppliers: [...state.suppliers, ...backup.suppliers.filter((s) => !supplierIds.has(s.id))],
    receiverAliases: { ...backup.receiverAliases, ...state.receiverAliases },
  });
  // 백업에 든 변경 기록·휴지통 중 이 브라우저에 없는 것만 더한다.
  if (backup.changeLog.length || backup.trash.length) {
    mergeHistory(backup.changeLog, backup.trash)
      .then(() => useStore.setState((s) => ({ historySeq: (s.historySeq || 0) + 1 })))
      .catch((err) => console.error('백업의 변경 기록·휴지통을 합치지 못했습니다:', err));
  }
}

export function backupFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `거래명세서-백업-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

export async function downloadBackup() {
  const json = JSON.stringify(await buildFullBackup(useStore.getState()));
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = backupFileName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- 연결한 파일에 자동 저장 (fileBackup.js) ----------
const backup = createFileBackup({
  handleKey: HANDLE_KEY,
  picker: {
    suggestedName: '거래명세서-저장내역.json',
    types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
  },
  makeContent: async (state) => JSON.stringify(await buildFullBackup(state)),
  countOf: (state) => state.transactions.length,
  countInFile: async (file) => {
    if (!file.size) return 0;
    try { const d = JSON.parse(await file.text()); return Array.isArray(d.transactions) ? d.transactions.length : null; } catch { return null; }
  },
  delayMs: WRITE_DELAY_MS,
  // historySeq: 변경 기록·휴지통이 늘 때마다(명세서 저장이 끝난 뒤) 다시 쓴다.
  watch: ['transactions', 'companies', 'suppliers', 'defaultSupplierId', 'receiverAliases', 'historySeq'],
});

export const useJsonBackupStatus = backup.useStatus;
export const initJsonBackup = () => backup.init();
export const connectJsonBackup = () => backup.connect();
export const reconnectJsonBackup = () => backup.reconnect();
export const disconnectJsonBackup = () => backup.disconnect();
export const writeJsonNow = (opts) => backup.writeNow(opts);
