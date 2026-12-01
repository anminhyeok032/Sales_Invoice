// 내 PC의 파일 하나에 저장된 내역을 자동으로 덮어쓰는 "연결된 백업 파일" (JSON 백업, 엑셀 보기 파일 공용).
//
// 파일 연결 정보(FileSystemFileHandle)는 IndexedDB에 두고, 내역·거래처·공급자 등이 바뀌면 잠깐 모았다가
// 파일 전체를 새로 쓴다. 브라우저가 파일 쓰기 허락을 잊었으면(다시 켠 뒤 등) 자동으로는 묻지 않고
// "다시 연결" 상태로 둔다 — 허락 창은 사용자가 단추를 눌렀을 때만 띄울 수 있다.
//
// 상태: checking | unsupported | disconnected | needs-permission | connected  (+ fileName, savedAt, error, busy)
//
// 크롬은 파일 쓰기 허락을 브라우저를 다시 켜면 거둔다. 기본 설정('사용하지 않는 사이트의 권한 삭제')에서는
// 한동안 쓰지 않은 사이트의 허락도 거둔다. 그래서 오랜만에 열면 연결이 '풀린' 것처럼 보인다(연결 정보는 남아 있다).
// reaskOnClick을 켜면 그런 상태일 때 앱 안 어디든 처음 누르는 순간 허락을 다시 묻는다(허락 창은 사용자가
// 무엇을 눌렀을 때만 띄울 수 있다). 창에서 '모든 방문에서 허용'을 고르면 다음부터는 묻지 않는다.
import { useSyncExternalStore } from 'react';
import useStore from '../store';
import { saveHandle, loadHandle, clearHandle, isFileSystemAccessSupported } from './fileHandleStore';

// checkExisting(file): 이미 있는 파일을 연결할 때 덮어써도 되는지 본다. 괜찮으면 null, 아니면 확인 창에 보일 경고 글.
// countInFile(file): 그 파일에 든 명세서 수(모르면 null). countOf(state): 앱의 명세서 수.
//
// 줄어듦 보호: 파일은 쓸 때마다 앱 내용으로 통째로 바뀐다. 앱이 비었거나(브라우저 저장소가 지워짐, 새 PC·다른 프로필)
// 갑자기 명세서가 크게 적으면, 그대로 쓰는 순간 파일에 있던 내역이 사라진다. 그래서 마지막으로 이 파일에 쓴 건수
// (처음이면 파일에서 센 건수)보다 크게 줄었으면 쓰지 않고 멈춘다(blocked). 사용자가 '그래도 덮어쓰기'를 누를 때만 쓴다.
const COUNT_KEY = (handleKey) => `fileBackupCount:${handleKey}`;
const readCount = (handleKey) => {
  try { const v = localStorage.getItem(COUNT_KEY(handleKey)); return v === null ? null : Number(v); } catch { return null; }
};
const saveCount = (handleKey, n) => { try { localStorage.setItem(COUNT_KEY(handleKey), String(n)); } catch { /* 없어도 동작 */ } };
export const shrinksTooMuch = (before, after) => before > 0 && (after === 0 || before - after > Math.max(5, before * 0.1));

// 파일이 다른 곳에 잡혀 있어 못 쓴 경우. 크롬은 임시 파일에 다 쓴 뒤 원래 파일과 바꿔치기하는데, 그 순간 원래 파일이
// 엑셀에 열려 있거나(엑셀은 연 파일을 잠근다) OneDrive·백신이 잡고 있거나 다른 창이 쓰는 중이면 이런 오류를 낸다.
// ('…the state had changed since it was read from disk' 등)
const isFileBusy = (err) => ['InvalidStateError', 'NoModificationAllowedError', 'NotReadableError', 'InvalidModificationError'].includes(err?.name)
  || /state had changed|in use|locked|being used/i.test(String(err?.message || ''));
const RETRY_MS = 30000;   // 못 쓰면 이만큼 뒤에 다시 쓴다(엑셀을 닫으면 저절로 저장되게)

// 앱 창이 여러 개여도 같은 파일에는 한 번에 한 창만 쓴다(Web Locks — 같은 PC·같은 브라우저의 창끼리 순서를 맞춘다).
const withFileLock = (key, fn) => (typeof navigator !== 'undefined' && navigator.locks?.request
  ? navigator.locks.request(`거래명세서-파일저장:${key}`, fn)
  : fn());

export function createFileBackup({ handleKey, picker, makeContent, delayMs, watch, reaskOnClick = false, checkExisting, countInFile, countOf }) {
  let status = { state: 'checking', fileName: '', savedAt: '', error: '', busy: false };
  const listeners = new Set();
  const setStatus = (patch) => {
    status = { ...status, ...patch };
    listeners.forEach((l) => l());
  };

  let handle = null;
  let timer = null;
  let started = false;
  let writing = null;   // 쓰는 중이면 그 Promise
  let again = false;    // 쓰는 동안 또 바뀌었으면 끝난 뒤 한 번 더
  let againDone = null; // 그 '한 번 더'가 끝나면 풀리는 약속(기다리는 쪽이 있으면)

  let forceOnce = false;
  let retryTimer = null;
  async function write() {
    if (!handle) return;
    // 저장소에서 내역을 다 읽기 전이면 쓰지 않는다 — 빈 목록으로 파일을 덮어쓰면 안 된다.
    if (!useStore.getState().transactionsLoaded) return;
    if (writing) {
      // 쓰는 중이면 끝난 뒤 한 번 더 쓴다. 기다리는 쪽(저장 완료 표시)은 그 '한 번 더'가 끝날 때까지 기다린다.
      again = true;
      if (!againDone) {
        let resolve;
        const promise = new Promise((r) => { resolve = r; });
        againDone = { promise, resolve };
      }
      return againDone.promise;
    }
    clearTimeout(retryTimer);
    writing = withFileLock(handleKey, async () => {
      let writable = null;
      try {
        if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
          setStatus({ state: 'needs-permission' });
          armReask();
          return;
        }
        const state = useStore.getState();
        if (countOf) {
          const now = countOf(state);
          let before = readCount(handleKey);
          if (before === null && countInFile) {
            before = await countInFile(await handle.getFile()).catch(() => null);
          }
          if (!forceOnce && before !== null && shrinksTooMuch(before, now)) {
            setStatus({
              blocked: { before, now },
              error: `앱의 명세서(${now.toLocaleString()}건)가 ${handle.name}에 들어 있는 것(${before.toLocaleString()}건)보다 크게 적어서 파일을 덮어쓰지 않았습니다. `
                + '이 PC·브라우저의 저장 내역이 비었거나 다른 곳일 수 있습니다. 정말 지금 내용으로 바꾸려면 \'그래도 덮어쓰기\'를 누르세요.',
            });
            return;
          }
        }
        forceOnce = false;
        setStatus({ busy: true });
        const content = await makeContent(state);
        writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
        writable = null;
        if (countOf) saveCount(handleKey, countOf(state));
        setStatus({ state: 'connected', savedAt: new Date().toLocaleTimeString(), error: '', blocked: null, retrying: false });
      } catch (err) {
        // 쓰다 만 임시 파일은 버린다(원래 파일은 그대로 — 바꿔치기 전에 실패했으므로 마지막 저장 내용이 남아 있다).
        if (writable) await writable.abort().catch(() => {});
        const when = new Date(Date.now() + RETRY_MS).toLocaleTimeString();
        setStatus({
          retrying: true,
          error: isFileBusy(err)
            ? `${handle.name}에 저장하지 못했습니다. 엑셀에서 이 파일을 열어 두었거나(또는 OneDrive·백신이 잠깐 잡고 있음) 다른 곳에서 쓰는 중입니다. `
              + `엑셀에서 닫으면 저절로 다시 저장합니다(30초마다 다시 시도, 다음 ${when}). 앱의 저장 내역은 안전합니다.`
            : `저장 실패: ${err.message} — 30초마다 다시 시도합니다(다음 ${when}). 앱의 저장 내역은 안전합니다.`,
        });
        // 연결돼 있는 동안 다시 시도한다(허락이 꺼지면 write가 needs-permission으로 바꾸고 멈춘다).
        retryTimer = setTimeout(() => { if (handle && status.state === 'connected') write(); }, RETRY_MS);
      } finally {
        setStatus({ busy: false });
      }
    });
    await writing;
    writing = null;
    if (again) {
      again = false;
      const waiting = againDone;
      againDone = null;
      await write();
      waiting?.resolve();
    }
  }

  // 허락이 꺼져 있으면 다음 클릭 때 한 번 다시 묻는다. 그 클릭이 '다시 켜기' 단추면(data-file-reconnect)
  // 단추가 직접 묻으므로 여기서는 건너뛴다(허락 창이 두 번 뜨지 않게).
  let armed = false;
  function armReask() {
    if (!reaskOnClick || armed || typeof document === 'undefined') return;
    armed = true;
    const onDown = async (e) => {
      if (e.target instanceof Element && e.target.closest('[data-file-reconnect]')) return;
      document.removeEventListener('pointerdown', onDown, true);
      armed = false;
      if (!handle || status.state !== 'needs-permission') return;
      try {
        if ((await handle.requestPermission({ mode: 'readwrite' })) === 'granted') {
          setStatus({ state: 'connected', error: '' });
          write();
        }
      } catch { /* 허락 창을 띄울 수 없는 때(예: 창이 뒤에 있음) — 단추로 다시 켤 수 있다 */ }
    };
    document.addEventListener('pointerdown', onDown, true);
  }

  function schedule() {
    if (status.state !== 'connected') return;
    clearTimeout(timer);
    timer = setTimeout(write, delayMs);
  }

  async function attach(picked) {
    await saveHandle(handleKey, picked);
    handle = picked;
    try { localStorage.removeItem(COUNT_KEY(handleKey)); } catch { /* 없어도 동작 */ }
    setStatus({ state: 'connected', fileName: picked.name, error: '' });
    await write();
  }

  return {
    useStatus: () => useSyncExternalStore(
      (l) => { listeners.add(l); return () => listeners.delete(l); },
      () => status,
    ),

    // 앱 시작 시 한 번(내역을 다 읽은 뒤). 연결해 둔 파일이 있으면 이어서 쓴다.
    async init() {
      if (started) return;
      started = true;
      if (!isFileSystemAccessSupported()) {
        setStatus({ state: 'unsupported' });
        return;
      }
      handle = await loadHandle(handleKey).catch(() => null);
      if (!handle) {
        setStatus({ state: 'disconnected' });
      } else {
        const granted = (await handle.queryPermission({ mode: 'readwrite' })) === 'granted';
        setStatus({ state: granted ? 'connected' : 'needs-permission', fileName: handle.name });
        if (!granted) armReask();
        // 앱을 열 때 한 번 최신 상태로 다시 쓴다. 지난번에 저장 직후 바로 창을 닫았거나(모아 쓰는 시간 안),
        // 다른 PC·브라우저에서 바뀐 것이 있어도 파일이 앱과 맞춰진다. 허락이 없으면 묻지 않고 넘어간다.
        if (granted) write();
      }
      useStore.subscribe((state, prev) => {
        if (watch.some((key) => state[key] !== prev[key])) schedule();
      });
    },

    // 새 파일을 만들어 연결(저장 창). 취소하면 아무것도 바꾸지 않는다.
    async connect() {
      let picked;
      try {
        picked = await window.showSaveFilePicker(picker);
      } catch (err) {
        if (err?.name === 'AbortError') return;
        throw err;
      }
      await attach(picked);
    },

    // 이미 있는 파일을 골라 연결(열기 창). 그 파일에 앱 내용을 덮어쓰므로, 앱이 만든 파일이 아니면 먼저 묻는다.
    async connectExisting() {
      let picked;
      try {
        [picked] = await window.showOpenFilePicker({ types: picker.types, multiple: false });
      } catch (err) {
        if (err?.name === 'AbortError') return;
        throw err;
      }
      if ((await picked.requestPermission({ mode: 'readwrite' })) !== 'granted') {
        throw new Error('파일에 쓰도록 허락하지 않아서 연결하지 않았습니다.');
      }
      const file = await picked.getFile();
      const warning = checkExisting ? await checkExisting(file) : null;
      if (warning && !window.confirm(`${warning}\n\n연결하면 이 파일의 내용이 모두 앱의 저장 내역으로 바뀝니다. 계속할까요?`)) return;
      // 파일에 든 명세서가 앱보다 크게 많으면(다른 PC의 백업 파일 등) 그 내역이 사라지므로 따로 한 번 더 묻는다.
      const inFile = countInFile ? await countInFile(file).catch(() => null) : null;
      const inApp = countOf ? countOf(useStore.getState()) : null;
      if (inFile !== null && inApp !== null && shrinksTooMuch(inFile, inApp)) {
        if (!window.confirm(`주의: ${picked.name}에는 명세서가 ${inFile.toLocaleString()}건 들어 있는데, 이 앱에는 ${inApp.toLocaleString()}건뿐입니다.\n`
          + `연결하면 파일이 앱 내용(${inApp.toLocaleString()}건)으로 바뀌어 파일에만 있던 내역이 사라집니다.\n\n`
          + '다른 PC의 내역을 옮기려는 것이라면 [취소]를 누르고, 그 PC에서 \'백업 파일 만들기\'로 만든 파일을 \'백업 파일 불러오기\'로 넣으세요.\n'
          + '그래도 이 파일을 지금 앱 내용으로 바꿀까요?')) return;
        forceOnce = true;
      }
      await attach(picked);
    },

    // 허락이 풀린 경우. 단추를 눌렀을 때만 부른다.
    async reconnect() {
      if (!handle) return;
      if ((await handle.requestPermission({ mode: 'readwrite' })) === 'granted') {
        setStatus({ state: 'connected', error: '' });
        await write();
      }
    },

    async disconnect() {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      await clearHandle(handleKey);
      handle = null;
      setStatus({ state: 'disconnected', fileName: '', savedAt: '', error: '' });
    },

    // 지금 바로 쓰기(연결돼 있을 때만). force: 줄어듦 보호를 이번 한 번 넘긴다('그래도 덮어쓰기').
    // 모아 쓰기(delayMs)를 기다리지 않고 바로 쓴다. 쓰기가 끝나면(성공·실패 모두) 풀린다 — 결과는 getStatus()로.
    writeNow: ({ force = false } = {}) => { if (force) forceOnce = true; clearTimeout(timer); return write(); },
    getStatus: () => status,
  };
}
