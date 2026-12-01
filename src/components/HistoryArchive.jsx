import { useEffect, useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import useStore from '../store';
import CollapsibleCard from './CollapsibleCard';
import { loadTrash, loadChangeLog, restoreTrashEntries, restoreLogVersion, ACTION_LABEL, formatAt } from '../lib/changeHistory';

// 저장된 내역 아래의 '휴지통'과 '변경 기록'. 둘 다 자동으로 쌓인다(store.persistChanges). 처음에는 접혀 있고,
// 펼쳤을 때만 저장소에서 읽는다(기록이 많아도 평소 화면이 느려지지 않게).
const won = (n) => Number(n || 0).toLocaleString();
const LOG_LIMIT = 500;

function useHistoryData(loader) {
  const historySeq = useStore((s) => s.historySeq);
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    loader().then((d) => { if (alive) setData(d); }).catch(() => { if (alive) setData([]); });
    return () => { alive = false; };
  }, [historySeq, loader]);
  return data;
}

function TrashList({ onMessage }) {
  const trash = useHistoryData(loadTrash);
  // 같은 때 같은 묶음에서 지운 장들을 한 줄로 묶는다.
  const groups = useMemo(() => {
    const map = new Map();
    (trash || []).forEach((e) => {
      const k = `${e.deletedAt}|${e.tx.groupId || e.tx.id}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(e);
    });
    return [...map.values()].reverse();   // 최근에 지운 것부터
  }, [trash]);
  if (!trash) return <p style={{ color: '#64748b' }}>불러오는 중…</p>;
  if (!groups.length) return <p style={{ color: '#64748b' }}>휴지통이 비어 있습니다. 명세서를 지우면 여기에 자동으로 모입니다.</p>;
  return (
    <div className="history-list">
      <table className="data-table history-table">
        <thead>
          <tr>
            <th style={{ width: '7.5rem' }}>지운 때</th>
            <th style={{ width: '5.6rem' }}>작성일자</th>
            <th>제목 · 내용</th>
            <th style={{ width: '22%' }}>상호명</th>
            <th className="num" style={{ width: '6rem' }}>금액</th>
            <th style={{ width: '5.5rem' }} />
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const first = g[0].tx;
            const lines = g.reduce((a, e) => a + (e.tx.items || []).length, 0);
            const supply = g.reduce((a, e) => a + (e.tx.items || []).reduce((s, i) => s + (Number(i.supply) || 0), 0), 0);
            return (
              <tr key={g[0].trashId} style={{ cursor: 'default' }}>
                <td>{formatAt(g[0].deletedAt)}</td>
                <td>{first.date}</td>
                <td title={(first.items || []).map((i) => i.name).join(', ')}>
                  {first.title && <strong>{first.title} </strong>}
                  {(first.items || [])[0]?.name || ''}{lines > 1 ? ` 외 ${lines - 1}줄` : ''}
                  {g.length > 1 && <span className="history-pages-badge" style={{ marginLeft: '0.3rem' }}>{g.length}장</span>}
                </td>
                <td>{first.companyName}</td>
                <td className="num">{won(supply)}</td>
                <td style={{ textAlign: 'center', padding: 0 }}>
                  <button className="btn" style={{ padding: '0.1rem 0.4rem', fontSize: '0.75rem' }}
                    onClick={async () => {
                      const n = await restoreTrashEntries(g);
                      onMessage(`휴지통에서 ${n}장을 되살렸습니다. 저장된 거래명세서 목록에서 볼 수 있습니다.`);
                    }}>
                    <RotateCcw size={12} /> 되살리기
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ChangeLogList({ onMessage }) {
  const log = useHistoryData(loadChangeLog);
  if (!log) return <p style={{ color: '#64748b' }}>불러오는 중…</p>;
  if (!log.length) return <p style={{ color: '#64748b' }}>아직 기록이 없습니다. 명세서를 저장·수정·삭제하면 자동으로 쌓입니다.</p>;
  const recent = log.slice(-LOG_LIMIT).reverse();
  return (
    <>
      {log.length > LOG_LIMIT && (
        <p style={{ margin: '0 0 0.4rem', fontSize: '0.75rem', color: '#64748b' }}>
          전체 {log.length.toLocaleString()}건 중 최근 {LOG_LIMIT}건만 보입니다(전체는 백업 파일·엑셀 파일에 들어 있습니다).
        </p>
      )}
      <div className="history-list">
        <table className="data-table history-table">
          <thead>
            <tr>
              <th style={{ width: '7.5rem' }}>때</th>
              <th style={{ width: '3.2rem' }}>동작</th>
              <th style={{ width: '5.6rem' }}>작성일자</th>
              <th>제목 · 내용</th>
              <th style={{ width: '20%' }}>상호명</th>
              <th className="num" style={{ width: '6rem' }}>금액</th>
              <th style={{ width: '6.5rem' }} />
            </tr>
          </thead>
          <tbody>
            {recent.map((e) => {
              const shown = e.after || e.before || {};
              const beforeLines = e.before ? (e.before.items || []).length : null;
              return (
                <tr key={e.seq} style={{ cursor: 'default' }}>
                  <td>{formatAt(e.at)}</td>
                  <td className={`log-action log-action--${e.action}`}>{ACTION_LABEL[e.action] || e.action}</td>
                  <td>{e.date}</td>
                  <td title={(shown.items || []).map((i) => i.name).join(', ')}>
                    {e.title && <strong>{e.title} </strong>}
                    {(shown.items || [])[0]?.name || ''} · {e.lines}줄
                    {e.action === 'change' && beforeLines !== null && beforeLines !== e.lines && <span style={{ color: '#b45309' }}> (전: {beforeLines}줄)</span>}
                  </td>
                  <td>{e.companyName}</td>
                  <td className="num">{won(e.supply)}</td>
                  <td style={{ textAlign: 'center', padding: 0 }}>
                    {e.before && (
                      <button className="btn" style={{ padding: '0.1rem 0.4rem', fontSize: '0.75rem' }}
                        title="바뀌기(지워지기) 전 내용을 새 명세서(사본)로 더합니다. 지금 명세서는 그대로입니다"
                        onClick={() => {
                          restoreLogVersion(e);
                          onMessage('이전 내용을 사본으로 더했습니다. 저장된 거래명세서 목록에서 "(이전 내용 …)" 제목으로 찾을 수 있습니다.');
                        }}>
                        <RotateCcw size={12} /> 이전 내용
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function HistoryArchive() {
  const [message, setMessage] = useState('');
  return (
    <>
      <CollapsibleCard title="휴지통" defaultOpen={false}
        subheader={message ? <p style={{ margin: '0 0 0.5rem', color: '#16a34a', fontSize: '0.875rem' }}>{message}</p> : null}>
        <p style={{ margin: '0 0 0.5rem', fontSize: '0.8125rem', color: '#64748b' }}>
          지운 명세서(덮어쓰면서 사라진 장 포함)가 자동으로 모입니다. 되살리면 원래 자리로 돌아오고, 같은 명세서가 이미 있으면 사본으로 들어옵니다.
        </p>
        <TrashList onMessage={setMessage} />
      </CollapsibleCard>
      <CollapsibleCard title="변경 기록" defaultOpen={false}>
        <p style={{ margin: '0 0 0.5rem', fontSize: '0.8125rem', color: '#64748b' }}>
          명세서의 추가·변경·삭제가 어디서 했든 모두 자동으로 기록됩니다. 바뀌기 전 내용이 남아 있어 '이전 내용'으로 언제든 사본을 만들 수 있습니다.
        </p>
        <ChangeLogList onMessage={setMessage} />
      </CollapsibleCard>
    </>
  );
}

export default HistoryArchive;
