import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson } from '../api.js';
import { S } from '../strings.js';
import { fmtTime, historyUrl } from '../historyFormat.js';
import { fmtDelta } from '../packLogic.js';
import Message from '../components/Message.jsx';

export default function History() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null); // 'unauthorized' | 'failed'
  const seq = useRef(0);

  const load = useCallback(async (query) => {
    const n = ++seq.current;
    try {
      const data = await getJson(historyUrl(query));
      if (n === seq.current) { setRows(data.rows); setError(null); }
    } catch (e) {
      if (n === seq.current) setError(e.status === 401 ? 'unauthorized' : 'failed');
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(q), 300);
    return () => clearTimeout(t);
  }, [q, load]);

  if (error === 'unauthorized') return <Message title={S.unauthorizedTitle} body={S.unauthorizedBody} />;

  return (
    <section>
      <header className="page-head">
        <h1>{S.historyTitle}</h1>
        <p className="muted">{S.historySubtitle}</p>
      </header>

      <label className="field history__search">
        <span className="field__label">{S.historySearch}</span>
        <input className="input" type="search" value={q} placeholder={S.historySearchPlaceholder} onChange={(e) => setQ(e.target.value)} />
      </label>

      {error === 'failed' && (
        <Message title={S.historyErrorTitle} body={S.errorBody} action={<button type="button" className="btn" onClick={() => load(q)}>{S.retry}</button>} />
      )}

      {!error && rows === null && <p className="muted" role="status">{S.historyLoading}</p>}

      {!error && rows?.length === 0 && (q.trim()
        ? <p className="muted" role="status">{S.historyNoMatch}</p>
        : <Message title={S.historyEmpty} body={S.historyEmptyBody} />)}

      {!error && rows?.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{S.colTime}</th>
                <th scope="col">{S.colProduct}</th>
                <th scope="col">{S.colSku}</th>
                <th scope="col" className="num">{S.colChange}</th>
                <th scope="col">{S.colReason}</th>
                <th scope="col">{S.colSource}</th>
                <th scope="col">{S.colOrder}</th>
                <th scope="col">{S.colNote}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{fmtTime(r.created_at)}</td>
                  <td>{r.title}</td>
                  <td>{r.sku}</td>
                  <td className="num"><span className={r.delta > 0 ? 'delta delta--plus' : 'delta delta--minus'}>{fmtDelta(r.delta)}</span></td>
                  <td>{S.reasons[r.reason] ?? r.reason}</td>
                  <td>{S.sources[r.source] ?? r.source}</td>
                  <td className="order-number">{r.order_name}</td>
                  <td>{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
