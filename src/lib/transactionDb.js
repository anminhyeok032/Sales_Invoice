// 저장된 거래명세서 내역은 IndexedDB에 둔다.
//
// 기존 프로그램(Tradetax.gdb)에서 넘어온 내역만 3MB가 넘는데, localStorage는
// UTF-16으로 계산해서 약 5.6MB를 잡아먹는다. 브라우저 한도(보통 5MB)를 그냥 넘긴다.
// 그래서 transactions만 zustand persist(localStorage)에서 빼내 여기에 저장한다.
// 나머지 상태(회사 정보, 거래처, 엑셀 세션)는 작아서 localStorage 그대로 둔다.
//
// 핸들 저장용 DB(fileHandleStore.js)와는 다른 DB를 쓴다. 같은 DB에 스토어를
// 추가하려면 버전을 올려야 하고, 그러면 이미 저장된 파일 핸들 쪽을 건드리게 된다.
//
// v2: 명세서를 한 건씩(키 = 명세서 id) 'tx' 스토어에 둔다. v1은 'kv'의 'transactions' 키 하나에
// 목록 전체를 통째로 넣었는데, 창을 두 개 열어 두면 나중에 저장한 창의 목록이 다른 창에서 저장한
// 명세서를 지워 버렸다(각 창이 자기가 알던 목록 전체를 덮어씀). 이제는 바뀐 명세서만 쓰고 지운
// 명세서만 지우므로 다른 창의 저장을 건드리지 않는다. v1의 목록은 업그레이드할 때 'tx'로 옮기고,
// 'kv'의 옛 목록은 손대지 않고 남겨 둔다(옮기기 전 상태의 사본).
//
// v3: 'log'(변경 기록)와 'trash'(휴지통) 스토어. 명세서를 더하고·바꾸고·지울 때마다 같은 트랜잭션 안에서
// 기록을 남기므로, 명세서가 바뀌었는데 기록이 없는 일은 생기지 않는다. 바뀌기 전 내용(before)을 통째로 남겨서
// 덮어쓰거나 지운 내용도 언제든 되살릴 수 있다. 지운 명세서는 휴지통에도 들어간다. 둘 다 자동으로 쌓이기만 한다.

const DB_NAME = '거래명세서-자동-관리-data';
const DB_VERSION = 3;
const KV_STORE = 'kv';
const TX_STORE = 'tx';
const LOG_STORE = 'log';       // { seq(자동), at, action: 'add'|'change'|'delete', id, …요약, before, after }
const TRASH_STORE = 'trash';   // { trashId, deletedAt, tx }
const LEGACY_KEY = 'transactions';
// 'tx' 스토어를 한 번이라도 준비했는지. 없으면 최초 실행(아직 저장한 적 없음).
const READY_KEY = 'txStoreReady';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      const upgradeTx = req.transaction;
      if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
      if (!db.objectStoreNames.contains(TX_STORE)) db.createObjectStore(TX_STORE);
      if (!db.objectStoreNames.contains(LOG_STORE)) db.createObjectStore(LOG_STORE, { keyPath: 'seq', autoIncrement: true });
      if (!db.objectStoreNames.contains(TRASH_STORE)) db.createObjectStore(TRASH_STORE, { keyPath: 'trashId' });
      // v1 -> v2: 통째로 들어 있던 목록을 한 건씩 옮긴다(같은 업그레이드 트랜잭션 안이라 중간에 끊기지 않는다).
      if (event.oldVersion === 1) {
        const kv = upgradeTx.objectStore(KV_STORE);
        const getReq = kv.get(LEGACY_KEY);
        getReq.onsuccess = () => {
          const legacy = getReq.result;
          if (!Array.isArray(legacy)) return;
          const store = upgradeTx.objectStore(TX_STORE);
          legacy.forEach((t) => { if (t && t.id != null) store.put(t, String(t.id)); });
          kv.put(true, READY_KEY);
        };
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // 다른 창이 더 새 버전으로 열려고 하면 이 연결을 닫아 막지 않게 한다.
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('다른 창이 예전 버전으로 열려 있어 저장소 업그레이드를 기다리는 중입니다.');
  });
  return dbPromise;
}

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
});

// 저장된 명세서 전부. 한 번도 준비한 적이 없으면(최초 실행) null — 빈 배열([])과 구별해야
// localStorage에 남아 있던 아주 옛 내역을 옮길지 알 수 있다.
export async function loadTransactions() {
  const db = await openDb();
  const tx = db.transaction([KV_STORE, TX_STORE], 'readonly');
  const readyReq = tx.objectStore(KV_STORE).get(READY_KEY);
  const allReq = tx.objectStore(TX_STORE).getAll();
  await done(tx);
  if (!readyReq.result && allReq.result.length === 0) return null;
  return allReq.result;
}

// 바뀐 명세서만 쓰고 지운 명세서만 지운다. 변경 기록과 휴지통도 같은 트랜잭션에서 함께 쓴다.
// 처음 준비 표시도 함께 남긴다.
export async function writeTransactionChanges(puts = [], deleteIds = [], logEntries = [], trashEntries = []) {
  const db = await openDb();
  const tx = db.transaction([KV_STORE, TX_STORE, LOG_STORE, TRASH_STORE], 'readwrite');
  const store = tx.objectStore(TX_STORE);
  puts.forEach((t) => store.put(t, String(t.id)));
  deleteIds.forEach((id) => store.delete(String(id)));
  const log = tx.objectStore(LOG_STORE);
  logEntries.forEach((e) => log.add(e));
  const trash = tx.objectStore(TRASH_STORE);
  trashEntries.forEach((e) => trash.put(e));
  tx.objectStore(KV_STORE).put(true, READY_KEY);
  return done(tx);
}

// 변경 기록 전부(오래된 것부터).
export async function loadChangeLog() {
  const db = await openDb();
  const tx = db.transaction(LOG_STORE, 'readonly');
  const req = tx.objectStore(LOG_STORE).getAll();
  await done(tx);
  return req.result;
}

// 휴지통 전부(먼저 지운 것부터).
export async function loadTrash() {
  const db = await openDb();
  const tx = db.transaction(TRASH_STORE, 'readonly');
  const req = tx.objectStore(TRASH_STORE).getAll();
  await done(tx);
  return req.result.sort((a, b) => String(a.deletedAt).localeCompare(String(b.deletedAt)));
}

// 휴지통에서 꺼낸(되살린) 것, 또는 영구 삭제한 것을 휴지통에서 뺀다. 변경 기록에는 되살린 일이 '추가'로 남는다.
export async function removeFromTrash(trashIds) {
  const db = await openDb();
  const tx = db.transaction(TRASH_STORE, 'readwrite');
  trashIds.forEach((id) => tx.objectStore(TRASH_STORE).delete(id));
  return done(tx);
}

// 휴지통에 두는 날수. 지운 지 이만큼 지난 항목은 저절로 영구 삭제된다(purgeExpiredTrash).
export const TRASH_KEEP_DAYS = 90;
const trashCutoff = (now = Date.now()) => new Date(now - TRASH_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
export const isTrashExpired = (e, now) => String(e?.deletedAt || '') < trashCutoff(now);

// 지운 지 TRASH_KEEP_DAYS일이 지난 휴지통 항목을 영구 삭제한다. 지운 수를 돌려준다.
export async function purgeExpiredTrash(now = Date.now()) {
  const expired = (await loadTrash()).filter((e) => isTrashExpired(e, now));
  if (expired.length) await removeFromTrash(expired.map((e) => e.trashId));
  return expired.length;
}

// 변경 기록도 같은 보관 기간(TRASH_KEEP_DAYS일)이 지나면 저절로 지운다. 지운 수를 돌려준다.
// 기록이 지워진 때 이전의 상태는 더 이상 다시 만들 수 없다(남은 가장 오래된 기록의 '바뀌기 전'이 그 앞 상태가 된다).
export const isLogExpired = (e, now) => String(e?.at || '') < trashCutoff(now);
export async function purgeExpiredLog(now = Date.now()) {
  const db = await openDb();
  const tx = db.transaction(LOG_STORE, 'readwrite');
  let removed = 0;
  // 전부 훑는다(백업에서 들인 기록은 seq가 새로 붙어서 seq 순서가 때 순서와 다를 수 있다).
  tx.objectStore(LOG_STORE).openCursor().onsuccess = (event) => {
    const cursor = event.target.result;
    if (!cursor) return;
    if (isLogExpired(cursor.value, now)) {
      cursor.delete();
      removed += 1;
    }
    cursor.continue();
  };
  await done(tx);
  return removed;
}

// 휴지통 비우기(전부 영구 삭제). 지운 수를 돌려준다.
export async function clearTrash() {
  const db = await openDb();
  const count = (await loadTrash()).length;
  const tx = db.transaction(TRASH_STORE, 'readwrite');
  tx.objectStore(TRASH_STORE).clear();
  await done(tx);
  return count;
}

// 백업 파일에서 되살릴 때: 없는 휴지통 항목·변경 기록만 더한다(이미 있는 것은 그대로).
// 보관 기간(TRASH_KEEP_DAYS)이 지난 휴지통 항목·변경 기록은 다시 들이지 않는다.
export async function mergeHistory(logEntries = [], trashEntries = []) {
  const db = await openDb();
  const existingLog = new Set((await loadChangeLog()).map((e) => `${e.at}|${e.id}|${e.action}`));
  const tx = db.transaction([LOG_STORE, TRASH_STORE], 'readwrite');
  const log = tx.objectStore(LOG_STORE);
  logEntries.forEach((e) => {
    if (existingLog.has(`${e.at}|${e.id}|${e.action}`) || isLogExpired(e)) return;
    const copy = { ...e };
    delete copy.seq;
    log.add(copy);
  });
  const trash = tx.objectStore(TRASH_STORE);
  trashEntries.forEach((e) => { if (e && e.trashId && !isTrashExpired(e)) trash.put(e); });
  return done(tx);
}

// 다른 창이 바꿨다고 알려 온 명세서들을 다시 읽는다. 지워져서 없는 것은 결과에 없다.
export async function readTransactions(ids) {
  const db = await openDb();
  const tx = db.transaction(TX_STORE, 'readonly');
  const store = tx.objectStore(TX_STORE);
  const reqs = ids.map((id) => store.get(String(id)));
  await done(tx);
  return reqs.map((r) => r.result).filter(Boolean);
}
