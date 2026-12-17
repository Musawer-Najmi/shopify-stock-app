import { useState } from 'react';
import { getJson, postJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { loadLocation } from '../locations.js';
import { fmtTime } from '../historyFormat.js';
import { useLoad, useSave } from '../hooks.js';
import { normalizeCode } from '../scan.js';
import { beepError, beepOk } from '../sound.js';
import ScanField from '../components/ScanField.jsx';
import ProductPicker from '../components/ProductPicker.jsx';
import Message from '../components/Message.jsx';
import { ConfirmButton, LocationSwitch, QtyInput, SaveStatus, loadState, locationName } from '../components/common.jsx';

const SUPPLIERS = ['SUPPLIER A', 'SUPPLIER B'];

export function PurchaseOrderList() {
  const load = useLoad('/api/pos');
  return (
    <section>
      <header className="page-head page-head--split">
        <div>
          <h1>{S.poTitle}</h1>
          <p className="muted">{S.poSubtitle}</p>
        </div>
        <a className="btn" href="#/po/new">{S.poNew}</a>
      </header>
      {loadState(load) ?? (load.data.orders.length === 0
        ? <Message title={S.poEmpty} body={S.poEmptyBody} />
        : (
          <ul className="rows">
            {load.data.orders.map((p) => (
              <li key={p.id}>
                <a className="row" href={`#/po/${p.id}`}>
                  <span className="row__name order-number">PO {p.id}</span>
                  <span className="row__meta">{p.supplier}{p.reference && ` · ${p.reference}`}</span>
                  <span className="row__meta">{locationName(p.location_id)} · {fmtTime(p.created_at)}</span>
                  <span className="row__meta">{S.poProgress(p.received, p.ordered)}</span>
                  <span className="badge">{S.poStatus[p.status]}</span>
                </a>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

/** New or draft purchase order. */
function PurchaseOrderForm({ po, onSaved }) {
  const [supplier, setSupplier] = useState(po?.supplier ?? '');
  const [reference, setReference] = useState(po?.reference ?? '');
  const [location, setLocation] = useState(po?.location_id ?? loadLocation);
  const [lines, setLines] = useState(() => (po?.lines ?? []).map((l) => ({
    variantId: l.variant_id, inventoryItemId: l.inventory_item_id, title: l.title, sku: l.sku, barcode: l.barcode, qty: l.qty, cost: l.cost ?? '',
  })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const change = (x, patch) => setLines((list) => list.map((l) => (l === x ? { ...l, ...patch } : l)));
  const onPick = (v) => setLines((list) => {
    const hit = list.find((l) => l.variantId === v.variantId);
    if (hit) return list.map((l) => (l === hit ? { ...l, qty: (Number(l.qty) || 0) + 1 } : l));
    return [...list, { variantId: v.variantId, inventoryItemId: v.inventoryItemId, title: v.title, sku: v.sku, barcode: v.barcodes[0] ?? null, qty: 1, cost: '' }];
  });
  const ready = supplier.trim() && lines.length > 0 && lines.every((l) => l.qty > 0);

  const save = async (markOrdered) => {
    setBusy(true);
    setError('');
    try {
      let saved = await postJson(po ? `/api/pos/${po.id}` : '/api/pos', { supplier, reference, locationId: location, lines });
      if (markOrdered) {
        try {
          saved = await postJson(`/api/pos/${saved.id}/status`, { status: 'ordered' });
        } catch (e) {
          setError(errorText(e)); // the draft exists: open it instead of creating a second one
        }
      }
      beepOk();
      onSaved(saved);
    } catch (e) {
      beepError();
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <>
      <div className="form-row">
        <label className="field grow">
          <span className="field__label">{S.poSupplier}</span>
          <input className="input" list="suppliers" maxLength={100} value={supplier} onChange={(e) => setSupplier(e.target.value)} />
          <datalist id="suppliers">{SUPPLIERS.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
        <label className="field grow">
          <span className="field__label">{S.poReference}</span>
          <input className="input" maxLength={100} placeholder="STOK 14.12.2026" value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <div className="field">
          <span className="field__label">{S.poDestination}</span>
          <LocationSwitch value={location} onChange={setLocation} />
        </div>
      </div>

      <ProductPicker location={location} onPick={onPick} disabled={busy} />

      {lines.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{S.colProduct}</th>
                <th scope="col">{S.colSku}</th>
                <th scope="col" className="num">{S.colQty}</th>
                <th scope="col" className="num">{S.colCost}</th>
                <th scope="col"><span className="sr-only">{S.remove}</span></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.variantId}>
                  <td>{l.title}</td>
                  <td>{l.sku}</td>
                  <td className="num"><QtyInput label={`${S.colQty} ${l.title}`} value={l.qty} onChange={(qty) => change(l, { qty })} /></td>
                  <td className="num"><input className="input qty" type="number" min="0" step="0.01" aria-label={`${S.colCost} ${l.title}`} value={l.cost} onChange={(e) => change(l, { cost: e.target.value })} /></td>
                  <td className="num"><button type="button" className="link" onClick={() => setLines((list) => list.filter((y) => y !== l))}>{S.remove}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="note note--error" role="status">{error}</p>
      <div className="action-bar">
        <button type="button" className="btn btn--secondary" disabled={busy || !ready} onClick={() => save(false)}>{S.poSaveDraft}</button>
        <button type="button" className="btn" disabled={busy || !ready} onClick={() => save(true)}>{S.poMarkOrdered}</button>
      </div>
    </>
  );
}

function Receive({ po, reload }) {
  const [now, setNow] = useState({}); // variant_id -> units being received
  const [binId, setBinId] = useState('');
  const [note, setNote] = useState({ text: '', tone: '' });
  const bins = useLoad(`/api/bins?location=${encodeURIComponent(po.location_id)}`);
  const saver = useSave();

  const left = (l) => l.qty - l.received;
  const total = Object.values(now).reduce((n, q) => n + (Number(q) || 0), 0);

  const add = (line) => setNow((m) => {
    const next = (Number(m[line.variant_id]) || 0) + 1;
    if (next > left(line)) { beepError(); setNote({ text: S.poTooMany(line.title), tone: 'error' }); return m; }
    beepOk();
    setNote({ text: `${line.title}: ${next}`, tone: 'ok' });
    return { ...m, [line.variant_id]: next };
  });

  const onScan = async (raw) => {
    const code = normalizeCode(raw);
    if (!code) return;
    if (saver.busy) { beepError(); setNote({ text: S.scanLocked, tone: 'error' }); return; }
    let line = po.lines.find((l) => l.barcode === code);
    if (!line) {
      try {
        const v = await getJson(`/api/variants/lookup?code=${encodeURIComponent(code)}&location=${encodeURIComponent(po.location_id)}`);
        line = po.lines.find((l) => l.variant_id === v.variantId);
      } catch { /* reported below */ }
    }
    if (!line) { beepError(); setNote({ text: S.poNotOnOrder(code), tone: 'error' }); return; }
    add(line);
  };

  const receive = () => saver.save(`/api/pos/${po.id}/receive`, {
      binId: binId ? Number(binId) : null,
      lines: Object.entries(now).filter(([, q]) => q > 0).map(([variantId, qty]) => ({ variantId, qty })),
  }, () => {
    setNow({});
    setNote({ text: '', tone: '' });
    saver.say(S.poReceived, 'ok');
    reload();
  });

  return (
    <>
      <ScanField label={S.itemScanLabel} placeholder={S.itemScanPlaceholder} onScan={onScan} />
      <p className={`note note--${note.tone}`} role="status">{note.text}</p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{S.colProduct}</th>
              <th scope="col">{S.colSku}</th>
              <th scope="col" className="num">{S.colOrdered}</th>
              <th scope="col" className="num">{S.colReceived}</th>
              <th scope="col" className="num">{S.colNow}</th>
            </tr>
          </thead>
          <tbody>
            {po.lines.map((l) => (
              <tr key={l.variant_id}>
                <td>{l.title}</td>
                <td>{l.sku}</td>
                <td className="num">{l.qty}</td>
                <td className="num">{l.received}</td>
                <td className="num">
                  {left(l) > 0
                    ? <QtyInput label={`${S.colNow} ${l.title}`} value={now[l.variant_id] ?? ''} disabled={saver.busy} onChange={(q) => setNow((m) => ({ ...m, [l.variant_id]: q === '' ? '' : Math.min(q, left(l)) }))} />
                    : <span className="delta delta--plus">✓</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="action-bar">
        <label className="field">
          <span className="field__label">{S.poBin}</span>
          <select className="input" value={binId} disabled={saver.busy} onChange={(e) => setBinId(e.target.value)}>
            <option value="">{S.noBin}</option>
            {bins.data?.bins.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
          </select>
        </label>
        <button type="button" className="btn" disabled={saver.busy || total === 0} onClick={receive}>{S.poReceive(total)}</button>
      </div>
      <SaveStatus saver={saver} />
    </>
  );
}

export function PurchaseOrderDetail({ id }) {
  const isNew = id === 'new';
  const load = useLoad(isNew ? null : `/api/pos/${id}`);
  const [error, setError] = useState('');
  const po = load.data;

  const close = async () => {
    try {
      await postJson(`/api/pos/${po.id}/status`, { status: 'closed' });
      load.reload();
    } catch (e) {
      beepError();
      setError(errorText(e));
    }
  };

  if (!isNew && !po) return loadState(load);
  const open = po && (po.status === 'ordered' || po.status === 'partial');

  return (
    <section>
      <a className="link pack__back" href="#/po">{S.poBack}</a>
      <header className="page-head page-head--split">
        <div>
          <h1>{isNew ? S.poNew : `PO ${po.id}`}</h1>
          {po && <p className="muted">{po.supplier} · {locationName(po.location_id)} · {S.poStatus[po.status]}{po.reference && ` · ${po.reference}`}</p>}
        </div>
        {po && po.status !== 'closed' && (
          <ConfirmButton className="btn btn--secondary" title={S.poCloseTitle} body={S.poCloseBody} confirm={S.poClose} onConfirm={close}>{S.poClose}</ConfirmButton>
        )}
      </header>
      <p className="note note--error" role="status">{error}</p>

      {(isNew || po.status === 'draft') && (
        <PurchaseOrderForm key={po?.id ?? 'new'} po={po} onSaved={(saved) => { if (isNew) window.location.hash = `#/po/${saved.id}`; else load.reload(); }} />
      )}
      {open && <Receive po={po} reload={load.reload} />}
      {po && (po.status === 'received' || po.status === 'closed') && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">{S.colProduct}</th><th scope="col">{S.colSku}</th><th scope="col" className="num">{S.colOrdered}</th><th scope="col" className="num">{S.colReceived}</th></tr></thead>
            <tbody>
              {po.lines.map((l) => <tr key={l.variant_id}><td>{l.title}</td><td>{l.sku}</td><td className="num">{l.qty}</td><td className="num">{l.received}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
