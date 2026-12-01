import React, { useState, useEffect, useRef } from 'react';
import useStore, { isCompaniesDirty } from '../store';
import { Plus, Trash2, Save, X, Link2, Unlink, RefreshCw, Star, ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react';
import {
  isFileSystemAccessSupported, pickExcelFile, loadCompanyHandle, clearCompanyHandle, ensurePermission, readCompaniesFromHandle, writeCompaniesToHandle, withTimeout, parseWorkbookToCompanies,
} from '../lib/companyExcelSync';
import CollapsibleCard from './CollapsibleCard';
import { useTransparentStamp } from '../lib/stampImage';
import { sortCompaniesByKeys, formatCreatedDate } from '../lib/companySort';
import { reconcileCompanies } from '../lib/companyIds';

function CompanyManager() {
  const {
    suppliers, defaultSupplierId, addSupplier, updateSupplier, deleteSupplier, setDefaultSupplier,
    companies, addCompany, updateCompany, deleteCompany, setCompanies,
    companyExcelFileName, setCompanyExcelFileName, markCompaniesSynced,
  } = useStore();
  // 업체목록.xls와 마지막으로 맞춘 목록과 지금 목록이 다른지(고쳤다가 되돌리면 다시 '저장할 것 없음').
  const companiesDirty = useStore(isCompaniesDirty);

  // 우리 회사(공급자)는 여러 개. 하나를 골라 편집한다. 입력한 내용은 바로 저장소에 반영된다.
  // (예전에는 이 화면 안에 사본을 두고 "저장"을 눌러야 반영했는데, 저장을 누르지 않고 다른 탭으로
  // 옮기거나 창을 닫으면 입력한 내용이 사라지고 추가만 된 빈 "새 공급자"가 남았다.)
  const [editingId, setEditingId] = useState(defaultSupplierId);
  const editing = suppliers.find((s) => s.id === editingId) || suppliers[0];
  const stampPreview = useTransparentStamp(editing.stamp);

  // --- Excel file sync (거래처 목록 <-> 업체목록.xls) ---
  const fileHandleRef = useRef(null);
  // checking(확인 중, 최대 몇 초) | unsupported | disconnected | needs-permission | connected | error(확인 실패)
  const [syncStatus, setSyncStatus] = useState('checking');
  const [syncError, setSyncError] = useState('');

  useEffect(() => {
    if (!isFileSystemAccessSupported()) {
      setSyncStatus('unsupported');
      return;
    }
    // 확인은 길어야 몇 초다. 저장소나 크롬이 답하지 않거나 오류가 나면 '확인 중'에 멈춰 있지 않고 '확인 실패'로
    // 바꿔서 다시 연결·불러오기 단추를 보인다(예전에는 여기서 멈추면 아무 단추도 없었다).
    let alive = true;
    (async () => {
      try {
        const handle = await withTimeout(loadCompanyHandle(), 5000, '연동 정보를 읽는 데 너무 오래 걸립니다');
        if (!alive) return;
        if (!handle) {
          setSyncStatus('disconnected');
          return;
        }
        fileHandleRef.current = handle;
        setCompanyExcelFileName(handle.name);
        const granted = (await withTimeout(handle.queryPermission({ mode: 'readwrite' }), 5000,
          '파일 허락을 확인하는 데 너무 오래 걸립니다')) === 'granted';
        if (!alive) return;
        if (granted) {
          setSyncStatus('connected');
          await loadFromFile(handle, { auto: true });
        } else {
          setSyncStatus('needs-permission');
        }
      } catch (err) {
        if (!alive) return;
        setSyncStatus('error');
        setSyncError(`엑셀 연동 상태를 확인하지 못했습니다 (${err.message}). 아래 단추로 다시 연결하거나 엑셀에서 불러오세요.`);
      }
    })();
    return () => { alive = false; };
  }, []);

  const loadFromFile = async (handle, { auto = false } = {}) => {
    try {
      const parsed = await readCompaniesFromHandle(handle);
      const state = useStore.getState();
      // 화면을 열 때 자동으로 읽는 경우: 앱에 엑셀로 아직 저장하지 않은 변경이 있으면 엑셀 내용으로 바꾸기 전에 묻는다.
      if (auto && isCompaniesDirty(state) && !window.confirm(
        '거래처 목록에 업체목록 엑셀로 아직 저장하지 않은 변경이 있습니다.\n'
        + '엑셀 내용으로 맞출까요? (엑셀에 없는 거래처는 그대로 남습니다)\n\n'
        + '[취소]를 누르면 앱의 목록을 그대로 두고, \'수정사항 저장하기\'로 엑셀에 저장할 수 있습니다.')) return;
      // 덮어쓰기가 아니라 합치기: 사업자번호(없으면 상호)로 지금 거래처와 맞춰 id를 이어 쓰고, 엑셀에 없는 거래처는 남긴다.
      // id가 바뀌지 않으므로 저장된 명세서의 공급받는자가 다른 회사로 바뀌지 않는다(lib/companyIds.js).
      const r = reconcileCompanies(state.companies, parsed);
      setCompanies(r.list);
      // '엑셀과 맞춘 목록'은 엑셀에 있는 것까지만 — 앱에만 있는 거래처가 있으면 '저장 안 된 변경'으로 보여 엑셀에 저장하게 한다.
      markCompaniesSynced(r.list.slice(0, r.list.length - r.keptOnlyInApp));
      setSyncError(r.keptOnlyInApp ? `업체목록 엑셀에 없는 거래처 ${r.keptOnlyInApp}곳은 앱에 그대로 남겼습니다(엑셀에 넣으려면 '수정사항 저장하기').` : '');
    } catch (err) {
      setSyncError('엑셀 파일을 읽는 중 오류가 발생했습니다: ' + err.message);
    }
  };

  const handleConnectExcel = async () => {
    try {
      const handle = await pickExcelFile();
      fileHandleRef.current = handle;
      setCompanyExcelFileName(handle.name);
      setSyncStatus('connected');
      await loadFromFile(handle);
    } catch (err) {
      if (err.name !== 'AbortError') {
        setSyncError('파일 연결에 실패했습니다: ' + err.message);
      }
    }
  };

  // 연동하지 않고 엑셀 파일 하나에서 거래처 목록을 불러온다(어느 상태에서든, 자동 연동이 안 되는 브라우저에서도).
  const importInputRef = useRef(null);
  const handleImportOnce = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = parseWorkbookToCompanies(await file.arrayBuffer());
      if (!parsed.length) throw new Error('거래처를 찾지 못했습니다. 업체목록 양식의 엑셀 파일인지 확인하세요.');
      // 합치기(덮어쓰기 아님): 같은 거래처는 엑셀 내용으로 고치고 id는 그대로, 새 거래처는 더하고, 엑셀에 없는 거래처는 남긴다.
      const r = reconcileCompanies(companies, parsed);
      if (!window.confirm(`${file.name}의 거래처 ${parsed.length}곳을 지금 목록에 합칠까요?\n`
        + `· 새로 추가: ${r.added}곳\n· 엑셀 내용으로 고침: ${r.updated}곳\n· 그대로: ${r.unchanged}곳\n`
        + `· 엑셀에 없어 그대로 남김: ${r.keptOnlyInApp}곳\n\n저장된 명세서의 공급받는자는 바뀌지 않습니다.`)) return;
      setCompanies(r.list);
      setSyncError('');
    } catch (err) {
      setSyncError('엑셀에서 불러오지 못했습니다: ' + err.message);
    }
  };

  const handleReconnectPermission = async () => {
    const handle = fileHandleRef.current;
    if (!handle) return;
    const granted = await ensurePermission(handle, 'readwrite');
    if (granted) {
      setSyncStatus('connected');
      await loadFromFile(handle);
    }
  };

  const handleManualReload = async () => {
    if (!fileHandleRef.current) return;
    if (companiesDirty && !window.confirm('저장하지 않은 변경사항이 있습니다. 엑셀 파일 내용으로 덮어쓰시겠습니까?')) {
      return;
    }
    await loadFromFile(fileHandleRef.current);
  };

  const handleSaveToExcel = async () => {
    if (!fileHandleRef.current) return;
    try {
      await writeCompaniesToHandle(fileHandleRef.current, companies);
      markCompaniesSynced(companies);
      setSyncError('');
    } catch (err) {
      setSyncError('엑셀 파일에 저장하는 중 오류가 발생했습니다: ' + err.message);
    }
  };

  const handleDisconnectExcel = async () => {
    await clearCompanyHandle();
    fileHandleRef.current = null;
    setCompanyExcelFileName('');
    setSyncStatus('disconnected');
    setSyncError('');
  };

  // --- 우리 회사 정보 (공급자) ---
  const handleMyCompChange = (field, value) => {
    updateSupplier(editing.id, { [field]: value });
  };

  const handleStampUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      handleMyCompChange('stamp', event.target.result);
    };
    reader.readAsDataURL(file);
  };

  const selectSupplier = (id) => {
    setEditingId(id);
  };

  const handleAddSupplier = () => {
    const id = addSupplier({ name: '새 공급자' });
    setEditingId(id);
  };

  const handleDeleteSupplier = () => {
    if (suppliers.length <= 1) return;
    if (!window.confirm(`${editing.name || '이 공급자'}를 삭제할까요?
이 공급자로 저장된 명세서는 다시 출력할 때 기본 공급자로 찍힙니다.`)) return;
    deleteSupplier(editing.id);
    const next = useStore.getState();
    const fallback = next.suppliers.find((s) => s.id === next.defaultSupplierId) || next.suppliers[0];
    setEditingId(fallback.id);
  };

  // 거래처 목록 정렬: 상호 / 등록일. 머리글을 누를 때마다 (처음 방향) -> 반대 방향 -> 정렬 없음(목록 순서)
  // 순으로 바뀐다. 보이는 순서만 바꾸고 목록 자체(엑셀에 저장되는 순서)는 그대로다.
  // 여러 기준 정렬: [{ key, dir }, …] 앞쪽이 1순위. 누른 순서대로 1순위, 2순위가 되고, 같은 칸을 다시 누르면
  // 순위는 그대로 두고 오름 → 내림 → 빼기로 바뀐다.
  const [companySort, setCompanySort] = useState([]);
  const companyTableRef = useRef(null);
  const toggleCompanySort = (key) => setCompanySort((prev) => {
    const first = key === 'created' ? 'desc' : 'asc';   // 등록일은 최근 것이 먼저
    const cur = prev.find((k) => k.key === key);
    if (!cur) return [...prev, { key, dir: first }];
    if (cur.dir === first) return prev.map((k) => (k.key === key ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : k));
    return prev.filter((k) => k.key !== key);
  });
  const sortedCompanies = sortCompaniesByKeys(companies, companySort);
  const sortHeader = (key, label) => {
    const rank = companySort.findIndex((k) => k.key === key);
    const on = rank >= 0;
    const Icon = !on ? ArrowUpDown : companySort[rank].dir === 'asc' ? ArrowUp : ArrowDown;
    return (
      <button
        type="button" className="th-filter"
        onClick={() => toggleCompanySort(key)}
        title={`${label} 기준 정렬 (눌러서 오름/내림/해제)`}
        style={on ? { backgroundColor: '#dbeafe', color: '#1d4ed8' } : undefined}
      >
        <span>{label}</span><Icon size={11} />{on && companySort.length > 1 && <span className="sort-rank">{rank + 1}</span>}
      </button>
    );
  };

  // --- 거래처 목록 (공급받는자) — local edits only mark the list dirty; saving to excel is a manual action ---
  const handleAddCompany = () => {
    addCompany({ name: '새 회사', regNo: '', president: '', address: '', businessType: '', businessItem: '', phone: '' });
    // 새 거래처는 목록 맨 위에 들어간다. 정렬이 걸려 있으면 엉뚱한 자리로 가서 못 찾으므로 정렬을 풀고,
    // 곧바로 그 줄의 상호 칸에 커서를 둔다.
    setCompanySort([]);
    setTimeout(() => {
      const input = companyTableRef.current?.querySelector('tbody tr input');
      input?.focus();
      input?.select();
    }, 0);
  };

  const handleUpdateCompany = (id, patch) => {
    updateCompany(id, patch);
  };

  const handleDeleteCompany = (id) => {
    const comp = companies.find((c) => c.id === id);
    if (!window.confirm(`거래처 '${comp?.name || '(이름 없음)'}'을(를) 삭제할까요?
이미 저장된 명세서는 발행할 때 고정된 정보로 그대로 찍힙니다.`)) return;
    deleteCompany(id);
  };

  return (
    <div>
      <div className="header">
        <h1>업체 관리</h1>
      </div>

      <CollapsibleCard
        title="우리 회사 정보 (공급자)"
        count={`${suppliers.length}곳`}
        actions={<button className="btn" onClick={handleAddSupplier}><Plus size={16} /> 공급자 추가</button>}
      >
        {/* 명세서 작성/출력 화면에서 이 목록 중 하나를 고른다. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
          {suppliers.map((s) => {
            const active = s.id === editing.id;
            return (
              <button
                key={s.id}
                className="btn"
                onClick={() => selectSupplier(s.id)}
                style={{
                  borderColor: active ? '#93c5fd' : undefined,
                  backgroundColor: active ? '#eff6ff' : undefined,
                  color: active ? '#2563eb' : undefined,
                  fontWeight: active ? 700 : 500,
                }}
              >
                {s.name || '(이름 없음)'}
                {s.id === defaultSupplierId && (
                  <span style={{
                    fontSize: '0.6875rem', fontWeight: 600, color: '#1d4ed8', backgroundColor: '#dbeafe',
                    border: '1px solid #93c5fd', borderRadius: '4px', padding: '0 5px',
                  }}>기본</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="grid-3">
          <div className="input-group">
            <label className="input-label">등록번호</label>
            <input className="input-field" value={editing.regNo} onChange={e => handleMyCompChange('regNo', e.target.value)} />
          </div>
          <div className="input-group">
            <label className="input-label">상호</label>
            <input className="input-field" value={editing.name} onChange={e => handleMyCompChange('name', e.target.value)} />
          </div>
          <div className="input-group">
            <label className="input-label">대표자</label>
            <input className="input-field" value={editing.president} onChange={e => handleMyCompChange('president', e.target.value)} />
          </div>
          <div className="input-group">
            <label className="input-label">업태</label>
            <input className="input-field" value={editing.businessType} onChange={e => handleMyCompChange('businessType', e.target.value)} />
          </div>
          <div className="input-group">
            <label className="input-label">종목</label>
            <input className="input-field" value={editing.businessItem} onChange={e => handleMyCompChange('businessItem', e.target.value)} />
          </div>
          <div className="input-group span-2">
            <label className="input-label">주소</label>
            <input className="input-field" value={editing.address} onChange={e => handleMyCompChange('address', e.target.value)} />
          </div>
          <div className="input-group" style={{ gridColumn: '1 / -1' }}>
            <label className="input-label">계좌번호 (명세서 왼쪽 아래에 그대로 찍힘, 비워 두면 안 찍힘)</label>
            <input className="input-field" placeholder="예: 은행 : 000000-00-000000 예금주"
              value={editing.account || ''} onChange={e => handleMyCompChange('account', e.target.value)} />
          </div>
        </div>

        <div className="input-group">
          <label className="input-label">도장(인) 이미지</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <div style={{
              width: '60px', height: '60px', border: '1px solid var(--border-color)', borderRadius: '6px',
              display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0,
              backgroundColor: '#f8fafc'
            }}>
              {editing.stamp ? (
                <img src={stampPreview} alt="도장 미리보기" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
              ) : (
                <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>미등록</span>
              )}
            </div>
            <label className="btn" style={{ cursor: 'pointer', margin: 0 }}>
              이미지 업로드
              <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handleStampUpload} />
            </label>
            {editing.stamp && (
              <button className="btn" style={{ color: 'red' }} onClick={() => handleMyCompChange('stamp', '')}>
                <X size={16} /> 삭제
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}>
          <span style={{ fontSize: '0.8125rem', color: '#64748b', marginRight: 'auto' }}>입력한 내용은 바로 저장됩니다.</span>
          <button className="btn" onClick={() => setDefaultSupplier(editing.id)} disabled={editing.id === defaultSupplierId}>
            <Star size={16} /> 기본 공급자로 지정
          </button>
          <button className="btn" style={{ color: 'red' }} onClick={handleDeleteSupplier} disabled={suppliers.length <= 1}
            title={suppliers.length <= 1 ? '공급자는 최소 하나 있어야 합니다' : undefined}>
            <Trash2 size={16} /> 이 공급자 삭제
          </button>
        </div>
      </CollapsibleCard>

      <CollapsibleCard
        title="거래처 목록 (공급받는자)"
        count={`${companies.length}곳`}
        actions={<button className="btn" onClick={handleAddCompany}><Plus size={16} /> 거래처 추가</button>}
        // 엑셀 연동 상태와 "수정사항 저장하기"는 목록을 접어도 계속 보여야 한다.
        subheader={<div style={{
          display: 'flex', alignItems: 'center', gap: '0.75rem', margin: '0 0 1rem',
          padding: '0.75rem', backgroundColor: '#f8fafc', borderRadius: '6px', flexWrap: 'wrap'
        }}>
          {syncStatus === 'checking' && (
            <span style={{ fontSize: '0.875rem', color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <RefreshCw size={14} className="spin" /> 엑셀 연동 상태 확인 중… (몇 초 안에 끝납니다)
            </span>
          )}
          {syncStatus === 'error' && (
            <>
              <span style={{ fontSize: '0.875rem', color: '#dc2626', fontWeight: 500 }}>엑셀 연동 확인 실패 — 지금은 연동되어 있지 않습니다.</span>
              <button className="btn btn-primary" onClick={handleConnectExcel}><Link2 size={16} /> 엑셀 파일 다시 연결</button>
            </>
          )}
          {syncStatus === 'unsupported' && (
            <span style={{ fontSize: '0.875rem', color: '#64748b' }}>
              이 브라우저는 엑셀 파일 자동 연동을 지원하지 않습니다 (Chrome 또는 Edge에서만 가능).
            </span>
          )}
          {syncStatus === 'disconnected' && (
            <>
              <span style={{ fontSize: '0.875rem', color: '#64748b' }}>업체목록.xls 파일과 연동되어 있지 않습니다.</span>
              <button className="btn" onClick={handleConnectExcel}><Link2 size={16} /> 엑셀 파일 연결</button>
            </>
          )}
          {syncStatus === 'needs-permission' && (
            <>
              <span style={{ fontSize: '0.875rem', color: '#b45309' }}>
                연결된 파일({companyExcelFileName})에 대한 접근 권한이 필요합니다.
              </span>
              <button className="btn btn-primary" onClick={handleReconnectPermission}><Link2 size={16} /> 다시 연결</button>
              <button className="btn" onClick={handleConnectExcel}><Link2 size={16} /> 다른 파일 연결</button>
            </>
          )}
          {syncStatus === 'connected' && (
            <>
              <span style={{ fontSize: '0.875rem', color: '#16a34a', fontWeight: 500 }}>
                연동됨: {companyExcelFileName}{companiesDirty ? ' (저장 안 된 변경사항 있음)' : ''}
              </span>
              <button className="btn" onClick={handleManualReload}><RefreshCw size={16} /> 엑셀에서 불러오기</button>
              <button className="btn btn-primary" onClick={handleSaveToExcel} disabled={!companiesDirty}><Save size={16} /> 수정사항 저장하기</button>
              <button className="btn" onClick={handleDisconnectExcel}><Unlink size={16} /> 연동 해제</button>
            </>
          )}
          {syncStatus !== 'connected' && syncStatus !== 'checking' && (
            <button className="btn" onClick={() => importInputRef.current?.click()}
              title="연동하지 않고 엑셀 파일(업체목록 양식) 하나에서 거래처 목록을 불러옵니다">
              <RefreshCw size={16} /> 엑셀에서 한 번 불러오기
            </button>
          )}
          <input ref={importInputRef} type="file" accept=".xls,.xlsx" onChange={handleImportOnce} style={{ display: 'none' }} />
          {syncError && <span style={{ fontSize: '0.875rem', color: 'red', width: '100%' }}>{syncError}</span>}
        </div>}
      >
        <div className="data-table-container">
          <table ref={companyTableRef} className="data-table data-table--cols">
            <thead>
              <tr>
                {/* 실제 거래처 데이터에서 가장 긴 값이 잘리지 않는 폭 */}
                <th style={{ minWidth: '230px' }}>{sortHeader('name', '상호(엑셀과 동일)')}</th>
                <th style={{ minWidth: '130px' }}>등록번호</th>
                <th style={{ minWidth: '170px' }}>대표자</th>
                <th style={{ minWidth: '100px' }}>업태</th>
                <th style={{ minWidth: '190px' }}>종목</th>
                <th style={{ minWidth: '460px' }}>주소</th>
                <th style={{ minWidth: '135px' }}>전화</th>
                <th style={{ minWidth: '84px' }}>{sortHeader('created', '등록일')}</th>
                <th style={{ width: '56px' }}>관리</th>
              </tr>
            </thead>
            <tbody>
              {sortedCompanies.map(comp => (
                <tr key={comp.id}>
                  <td><input className="input-field" value={comp.name} onChange={e => handleUpdateCompany(comp.id, { name: e.target.value })} /></td>
                  <td><input className="input-field" value={comp.regNo} onChange={e => handleUpdateCompany(comp.id, { regNo: e.target.value })} /></td>
                  <td><input className="input-field" value={comp.president} onChange={e => handleUpdateCompany(comp.id, { president: e.target.value })} /></td>
                  <td><input className="input-field" value={comp.businessType} onChange={e => handleUpdateCompany(comp.id, { businessType: e.target.value })} /></td>
                  <td><input className="input-field" value={comp.businessItem} onChange={e => handleUpdateCompany(comp.id, { businessItem: e.target.value })} /></td>
                  <td><input className="input-field" value={comp.address} onChange={e => handleUpdateCompany(comp.id, { address: e.target.value })} /></td>
                  <td><input className="input-field" value={comp.phone || ''} onChange={e => handleUpdateCompany(comp.id, { phone: e.target.value })} /></td>
                  <td style={{ fontSize: '0.8125rem', color: '#64748b', whiteSpace: 'nowrap' }} title="거래처를 추가한 날 (엑셀·기존 프로그램에서 불러온 것은 알 수 없음)">{formatCreatedDate(comp) || '-'}</td>
                  <td>
                    <button className="btn" style={{ padding: '0.25rem', color: 'red' }} onClick={() => handleDeleteCompany(comp.id)}>
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ marginTop: '1rem', fontSize: '0.875rem', color: '#64748b' }}>
            * 거래처 상호를 엑셀 파일의 '업체' 이름과 동일하게 입력해두면 명세서 작성 시 자동으로 정보가 불려옵니다.
            {syncStatus === 'connected' && ' 위 목록을 수정한 뒤에는 "수정사항 저장하기" 버튼을 눌러야 연동된 엑셀 파일에 반영됩니다.'}
          </p>
        </div>
      </CollapsibleCard>
    </div>
  );
}

export default CompanyManager;
