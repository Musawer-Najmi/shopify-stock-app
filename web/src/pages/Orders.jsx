import { useCallback, useEffect, useState } from 'react';
import { getJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { LOCATIONS, loadLocation, saveLocation } from '../locations.js';
import { classifyInput, pickOrder } from '../orderSearch.js';
import { beepError, beepOk } from '../sound.js';
import ScanField from '../components/ScanField.jsx';
import Message from '../components/Message.jsx';

const fmtDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const ordersUrl = (location, q) => `/api/orders?location=${encodeURIComponent(location)}${q ? `&q=${encodeURIComponent(q)}` : ''}`;

export default function Orders() {
  const [location, setLocation] = useState(loadLocation);
  const [q, setQ] = useState('');
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState(null); // 'unauthorized' | 'failed'
  const [note, setNote] = useState('');
  const [waiting, setWaiting] = useState(null); // { code, title, orders } for a scanned product

  const load = useCallback(async () => {
    try {
      const data = await getJson(ordersUrl(location, q));
      setOrders(data.orders);
      setError(null);
    } catch (e) {
      setError(e.status === 401 ? 'unauthorized' : 'failed');
    }
  }, [location, q]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 60_000);
    window.addEventListener('focus', load);
    return () => { clearInterval(timer); window.removeEventListener('focus', load); };
  }, [load]);

  const chooseLocation = (id) => { saveLocation(id); setLocation(id); setOrders(null); setWaiting(null); };

  const open = (id, code) => { window.location.hash = `#/orders/${id}?scan=${encodeURIComponent(code)}`; };

  // a finished item was scanned: open the order that is waiting for it
  const findWaiting = async (code) => {
    try {
      const data = await getJson(`/api/orders/waiting?code=${encodeURIComponent(code)}&location=${encodeURIComponent(location)}`);
      if (!data.orders.length) { beepError(); setNote(S.nobodyWaiting(data.product.title)); return; }
      beepOk();
      if (data.orders.length === 1) return open(data.orders[0].id, code);
      setWaiting({ code, title: data.product.title, orders: data.orders });
    } catch (e) {
      beepError();
      if (e.status === 401) setError('unauthorized');
      else setNote(errorText(e));
    }
  };

  const onScan = async (raw) => {
    const { kind, q: next } = classifyInput(raw);
    setNote('');
    setWaiting(null);
    if (kind === 'empty') return;
    if (kind === 'barcode') return findWaiting(next);
    try {
      const data = await getJson(ordersUrl(location, next));
      const hit = pickOrder(data.orders, next);
      if (hit) { window.location.hash = `#/orders/${hit.id}`; return; }
      setQ(next);
      setOrders(data.orders);
      setError(null);
    } catch (e) {
      setError(e.status === 401 ? 'unauthorized' : 'failed');
    }
  };

  if (error === 'unauthorized') {
    return <Message title={S.unauthorizedTitle} body={S.unauthorizedBody} />;
  }

  return (
    <section>
      <header className="page-head">
        <h1>{S.ordersTitle}</h1>
        <p className="muted">{S.ordersSubtitle}</p>
      </header>

      <div className="toolbar">
        <div className="segmented" role="group" aria-label={S.locationLabel}>
          {LOCATIONS.map((l) => (
            <button key={l.id} type="button" className="segmented__btn" aria-pressed={l.id === location} onClick={() => chooseLocation(l.id)}>
              {l.name}
            </button>
          ))}
        </div>
      </div>

      <ScanField label={S.scanLabel} placeholder={S.scanPlaceholder} onScan={onScan} />
      <p className="note" role="status">{note}</p>

      {waiting && (
        <div className="card">
          <p className="line__title">{S.waitingFor(waiting.orders.length, waiting.title)}</p>
          <ul className="rows">
            {waiting.orders.map((o) => (
              <li key={o.id}>
                <button type="button" className="row picker__row" onClick={() => open(o.id, waiting.code)}>
                  <span className="row__name order-number">{o.name}</span>
                  <span className="row__meta">{fmtDate(o.createdAt)}</span>
                  <span className="row__meta">{S.items(o.itemCount)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {q && (
        <p className="muted">
          {S.showingFor(q)}{' '}
          <button type="button" className="link" onClick={() => { setQ(''); setOrders(null); }}>{S.clearSearch}</button>
        </p>
      )}

      {error === 'failed' && <Message title={S.errorTitle} body={S.errorBody} action={<button type="button" className="btn" onClick={load}>{S.retry}</button>} />}

      {!error && orders === null && <p className="muted" role="status">{S.loading}</p>}

      {!error && orders?.length === 0 && (q
        ? <p className="muted">{S.noMatch}</p>
        : <Message title={S.emptyTitle} body={S.emptyBody} />)}

      {orders?.length > 0 && (
        <ul className="rows">
          {orders.map((o) => (
            <li key={o.id}>
              <a className="row" href={`#/orders/${o.id}`}>
                <span className="row__name order-number">{o.name}</span>
                <span className="row__meta">{fmtDate(o.createdAt)}</span>
                <span className="row__meta">{S.items(o.itemCount)}</span>
                {o.partial && <span className="badge">{S.partlyPacked}</span>}
                {o.packed && <span className="badge badge--done">{S.packed}</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
