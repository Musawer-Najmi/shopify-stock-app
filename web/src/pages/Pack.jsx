import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson, postJson } from '../api.js';
import { S } from '../strings.js';
import { LOCATIONS, loadLocation } from '../locations.js';
import { addUnit, applyScan, isComplete, normalizeCode } from '../scan.js';
import { attempt, hasScans, initialState, isLineDone, packBody, setBin, toggleArrived } from '../packLogic.js';
import { beepError, beepOk } from '../sound.js';
import ScanField from '../components/ScanField.jsx';
import QuickStock from '../components/QuickStock.jsx';
import Message from '../components/Message.jsx';

const Tick = () => (
  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

export default function Pack({ id, scan }) {
  const [location] = useState(loadLocation);
  const [order, setOrder] = useState(null);
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(null); // 'unauthorized' | 'not_found' | 'failed'
  const [msg, setMsg] = useState({ text: '', tone: '' });
  const [flash, setFlash] = useState(null); // { id, tone, n }
  // idle | sending | retry | failed_tag | done. Anything but idle locks scanning and ticks,
  // so a retry always posts the same body under the same actionId.
  const [phase, setPhase] = useState('idle');
  const [doneText, setDoneText] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const stateRef = useRef(null); // latest scans, read synchronously by back-to-back scanner events
  const phaseRef = useRef('idle');
  const actionId = useRef(null); // kept across every retry of one submit
  const scanRef = useRef(null);
  const dialogRef = useRef(null);
  const leaveTimer = useRef(null);
  const carried = useRef(scan); // the item scanned on the order list that opened this order

  const say = (text, tone) => setMsg({ text, tone });
  const go = (p) => { phaseRef.current = p; setPhase(p); };
  const update = (s) => { stateRef.current = s; setState(s); };

  const load = useCallback(async () => {
    try {
      const o = await getJson(`/api/orders/${id}?location=${encodeURIComponent(location)}`);
      setOrder(o);
      let first = initialState(o);
      if (carried.current && !o.packedBy) {
        const r = applyScan(first, carried.current);
        carried.current = null;
        if (r.result === 'ok') first = r.state; // counted, but never submitted before the packer sees the order
      }
      update(first);
      setLoadError(null);
    } catch (e) {
      setLoadError(e.status === 401 ? 'unauthorized' : e.status === 404 || e.status === 400 ? 'not_found' : 'failed');
    }
  }, [id, location]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  const submit = async () => {
    actionId.current ??= crypto.randomUUID();
    const body = packBody(stateRef.current, actionId.current, location);
    go('sending');
    const o = await attempt(() => postJson(`/api/orders/${id}/pack`, body));
    if (!o.keep) actionId.current = null;
    if (o.kind === 'done') {
      beepOk();
      setDoneText(o.res.complete ? S.packed : S.packedPartly);
      go('done');
      leaveTimer.current = setTimeout(() => { window.location.hash = '#/orders'; }, 1200);
    } else if (o.kind === 'failed_tag' || o.kind === 'retry') {
      beepError();
      go(o.kind);
    } else if (o.kind === 'over_scan') {
      beepError();
      say(S.orderChanged, 'error');
      await load();
      go('idle');
    } else if (o.kind === 'not_found' || o.kind === 'unauthorized') {
      setLoadError(o.kind);
    } else {
      beepError();
      say(S.packRejected, 'error');
      go('idle');
    }
  };

  const flashRow = (lineItemId, tone) => setFlash((f) => ({ id: lineItemId, tone, n: (f?.n ?? 0) + 1 }));

  const applied = (r) => {
    update(r.state);
    const l = r.state.lines.find((x) => x.lineItemId === r.lineItemId);
    beepOk();
    flashRow(r.lineItemId, 'ok');
    say(S.scannedOk(l.title, l.packed + l.scanned, l.needed), 'ok');
    if (isComplete(r.state)) submit();
  };

  const onScan = (raw) => {
    const code = normalizeCode(raw);
    if (!code || !stateRef.current) return;
    if (order.packedBy) { beepError(); say(S.alreadyPacked(order.packedBy), 'error'); return; }
    if (phaseRef.current !== 'idle') { beepError(); say(S.scanLocked, 'error'); return; }
    const r = applyScan(stateRef.current, raw);
    if (r.result === 'ok') return applied(r);
    beepError();
    if (r.lineItemId) flashRow(r.lineItemId, 'error');
    say({ unknown: S.unknownCode(code), complete: S.alreadyComplete(code), ambiguous: S.ambiguousCode, order: S.orderCode }[r.result], 'error');
  };

  const confirmItem = (lineItemId) => {
    if (phaseRef.current !== 'idle' || order.packedBy) return;
    const r = addUnit(stateRef.current, lineItemId);
    if (r.result === 'ok') applied(r);
    scanRef.current?.focus();
  };

  const onToggle = (lineItemId, unit) => {
    update(toggleArrived(stateRef.current, lineItemId, unit));
    scanRef.current?.focus(); // the next scanner burst must land in the scan field, not on the checkbox
  };

  const confirmPartial = () => { dialogRef.current?.close(); submit(); };

  if (loadError === 'unauthorized') return <Message title={S.unauthorizedTitle} body={S.unauthorizedBody} />;
  if (loadError === 'not_found') {
    return <Message title={S.packNotFound} body={S.packNotFoundBody} action={<a className="btn" href="#/orders">{S.back}</a>} />;
  }
  if (loadError === 'failed') {
    return <Message title={S.packErrorTitle} body={S.errorBody} action={<button type="button" className="btn" onClick={load}>{S.retry}</button>} />;
  }
  if (!order || !state) return <p className="muted" role="status">{S.packLoading}</p>;

  const locked = phase !== 'idle' || Boolean(order.packedBy);
  const locationName = LOCATIONS.find((l) => l.id === location)?.name;

  return (
    <section className="pack">
      <a className="link pack__back" href="#/orders">{S.back}</a>
      <header className="page-head pack__head">
        <div>
          <h1 className="order-number">{order.name}</h1>
          <p className="muted">{locationName}</p>
          {order.note && <p className="pack__note"><strong>{S.orderNote}:</strong> {order.note}</p>}
        </div>
        <div className="pack__actions">
          <button type="button" className="btn btn--secondary" disabled={locked || !hasScans(state)} onClick={() => dialogRef.current?.showModal()}>
            {S.packPartial}
          </button>
          <button type="button" className="btn btn--secondary" aria-expanded={panelOpen} aria-controls="quick-stock" onClick={() => setPanelOpen((v) => !v)}>
            {S.updateStock}
          </button>
        </div>
      </header>

      {order.packedBy && <p className="banner" role="status">{S.alreadyPacked(order.packedBy)}</p>}

      {phase === 'idle' && hasScans(state) && isComplete(state) && (
        <div className="banner banner--ok">
          <span>{S.allScanned}</span>
          <button type="button" className="btn" onClick={submit}>{S.completePacking}</button>
        </div>
      )}
      {phase === 'sending' && <p className="banner" role="status">{S.saving}</p>}
      {phase === 'done' && <p className="banner banner--ok" role="status"><Tick /> {doneText}</p>}
      {(phase === 'failed_tag' || phase === 'retry') && (
        <div className="banner banner--error" role="alert">
          <span>{phase === 'failed_tag' ? S.tagFailed : S.saveUnsure}</span>
          <button type="button" className="btn" onClick={submit}>{S.retryShort}</button>
        </div>
      )}

      {panelOpen
        ? <p className="muted scan-moved">{S.scanInPanel}</p>
        : <ScanField ref={scanRef} label={S.itemScanLabel} placeholder={S.itemScanPlaceholder} onScan={onScan} />}
      <p className={`note note--${msg.tone}`} role="status">{msg.text}</p>

      <ul className="lines">
        {state.lines.map((l) => {
          const done = isLineDone(l);
          const flashing = flash?.id === l.lineItemId;
          return (
            <li key={`${l.lineItemId}-${flashing ? flash.n : 0}`} className={`line${done ? ' line--done' : ''}${flashing ? ` line--flash-${flash.tone}` : ''}`}>
              {l.imageUrl
                ? <img className="line__img" src={l.imageUrl} alt={l.title} width="56" height="56" />
                : <div className="line__img" role="img" aria-label={l.title} />}
              <div className="line__body">
                <p className="line__title">{l.title}</p>
                <p className="line__meta">
                  {l.variantTitle && <span>{l.variantTitle}</span>}
                  {l.sku && <span>{S.sku} {l.sku}</span>}
                </p>
                {l.bins?.length > 0 && (
                  <label className="bin-pick">
                    <span>{S.takeFromBin}</span>
                    <select className="input" value={l.binId ?? ''} disabled={locked} onChange={(e) => update(setBin(stateRef.current, l.lineItemId, Number(e.target.value) || null))}>
                      {l.bins.map((b) => <option key={b.binId} value={b.binId}>{b.code} ({b.qty})</option>)}
                      <option value="">{S.noBin}</option>
                    </select>
                  </label>
                )}
                {l.available < 0 && l.scanned > 0 && (
                  <div className="arrived">
                    {l.arrivedUnits.map((v, i) => (
                      <label key={i} className="arrived__item">
                        <input type="checkbox" checked={v} disabled={locked} onChange={() => onToggle(l.lineItemId, i)} />
                        <span>{l.arrivedUnits.length > 1 ? S.arrivedUnit(i + 1) : S.arrived}</span>
                      </label>
                    ))}
                  </div>
                )}
                {l.barcodes.length === 0 && !done && (
                  <button type="button" className="btn btn--secondary confirm-item" disabled={locked} onClick={() => confirmItem(l.lineItemId)}>{S.confirmItem}</button>
                )}
              </div>
              <span className="line__count">{S.progress(l.packed + l.scanned, l.needed)}</span>
              <span className="line__tick">{done && <><Tick /><span className="sr-only">{S.lineDone}</span></>}</span>
            </li>
          );
        })}
      </ul>

      <dialog ref={dialogRef} className="dialog" aria-labelledby="partial-title" onClose={() => scanRef.current?.focus()}>
        <h2 id="partial-title">{S.packPartialTitle}</h2>
        <p className="muted">{S.packPartialBody}</p>
        <div className="dialog__actions">
          <button type="button" className="btn btn--secondary" autoFocus onClick={() => dialogRef.current?.close()}>{S.cancel}</button>
          <button type="button" className="btn" onClick={confirmPartial}>{S.packPartial}</button>
        </div>
      </dialog>

      <QuickStock id="quick-stock" open={panelOpen} onClose={() => setPanelOpen(false)} orderName={order.name} locationId={location} />
    </section>
  );
}
