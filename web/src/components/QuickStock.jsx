import { useRef, useState } from 'react';
import { getJson, postJson } from '../api.js';
import { S } from '../strings.js';
import { normalizeCode } from '../scan.js';
import { attempt, fmtDelta, parseDelta } from '../packLogic.js';
import { beepError, beepOk } from '../sound.js';
import ScanField from './ScanField.jsx';

const qty = (n) => (n == null ? S.unknownQty : String(n)); // null = unknown, never 0

/**
 * Right-hand "Update stock" panel. Stays mounted while hidden so an unconfirmed save keeps
 * its actionId and can still be retried after closing and reopening.
 */
export default function QuickStock({ id, open, onClose, orderName, locationId }) {
  const [found, setFound] = useState(null);
  const [msg, setMsg] = useState({ text: '', tone: '' });
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState(() => S.qsNoteFor(orderName));
  const [phase, setPhase] = useState('idle'); // idle | saving | retry; not idle = inputs locked
  const [session, setSession] = useState([]);
  const actionId = useRef(null); // kept across every retry of one save
  const lookupSeq = useRef(0);
  const scanRef = useRef(null);

  const say = (text, tone) => setMsg({ text, tone });
  const busy = phase !== 'idle';
  const delta = parseDelta(amount);

  const onScan = async (raw) => {
    const code = normalizeCode(raw);
    if (!code) return;
    if (busy) { beepError(); say(S.qsBusy, 'error'); return; }
    const n = ++lookupSeq.current;
    try {
      const v = await getJson(`/api/variants/lookup?code=${encodeURIComponent(code)}&location=${encodeURIComponent(locationId)}`);
      if (n !== lookupSeq.current) return; // a newer scan won
      beepOk();
      setFound(v);
      setAmount('');
      say('', '');
    } catch (e) {
      if (n !== lookupSeq.current) return;
      beepError();
      setFound(null);
      say(e.status === 409 ? S.ambiguousCode : e.status === 404 ? S.qsNotFound : e.status === 401 ? S.unauthorizedTitle : S.qsLookupFailed, 'error');
    }
  };

  const bump = (n) => {
    const cur = Number.parseInt(String(amount).replace('−', '-'), 10) || 0;
    setAmount(String(cur + n));
  };

  const save = async () => {
    if (!found || delta == null) return;
    actionId.current ??= crypto.randomUUID();
    const body = {
      actionId: actionId.current, locationId, variantId: found.variantId, inventoryItemId: found.inventoryItemId,
      title: found.title, sku: found.sku ?? null, delta, note: note.trim() || null, orderName,
    };
    setPhase('saving');
    const o = await attempt(() => postJson('/api/stock/adjust', body));
    if (!o.keep) actionId.current = null;
    if (o.kind === 'done') {
      const available = o.res?.available ?? null;
      beepOk();
      setFound({ ...found, available });
      setSession((list) => [{ key: body.actionId, title: found.title, sku: found.sku, delta, available }, ...list]);
      setAmount(''); // Save disabled again: a stray Enter cannot repeat the change
      setPhase('idle');
      say(S.qsSaved(qty(available)), 'ok');
      scanRef.current?.focus();
      return;
    }
    beepError();
    if (o.keep) { setPhase('retry'); say(o.kind === 'unauthorized' ? S.unauthorizedTitle : S.saveUnsure, 'error'); return; }
    setPhase('idle');
    say(S.qsRejected, 'error');
  };

  return (
    <aside id={id} className="qs" hidden={!open} aria-labelledby={`${id}-title`}>
      <div className="qs__head">
        <h2 id={`${id}-title`}>{S.updateStock}</h2>
        <button type="button" className="btn btn--secondary" onClick={onClose}>{S.closePanel}</button>
      </div>

      {open && <ScanField ref={scanRef} label={S.qsScanLabel} placeholder={S.qsScanPlaceholder} onScan={onScan} />}
      <p className={`note note--${msg.tone}`} role="status">{msg.text}</p>

      {found && (
        <div className="qs__item">
          <div className="qs__product">
            {found.imageUrl
              ? <img className="line__img" src={found.imageUrl} alt={found.title} width="56" height="56" />
              : <div className="line__img" role="img" aria-label={found.title} />}
            <div>
              <p className="line__title">{found.title}</p>
              {found.sku && <p className="line__meta"><span>{S.sku} {found.sku}</span></p>}
              <p className="line__meta"><span>{S.qsAvailable}: <strong>{qty(found.available)}</strong></span></p>
            </div>
          </div>

          <div className="qs__amount">
            <button type="button" className="btn btn--secondary qs__step" aria-label={S.minusOne} disabled={busy} onClick={() => bump(-1)}>{'−'}1</button>
            <label className="field">
              <span className="field__label">{S.qsAmount}</span>
              <input className="input" inputMode="numeric" autoComplete="off" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <button type="button" className="btn btn--secondary qs__step" aria-label={S.plusOne} disabled={busy} onClick={() => bump(1)}>+1</button>
          </div>

          <label className="field">
            <span className="field__label">{S.qsNote}</span>
            <input className="input" maxLength={200} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </label>

          {phase === 'retry'
            ? <button type="button" className="btn qs__save" onClick={save}>{S.retryShort}</button>
            : <button type="button" className="btn qs__save" disabled={busy || delta == null} onClick={save}>{phase === 'saving' ? S.saving : S.qsSave}</button>}
        </div>
      )}

      <h3 className="qs__session-title">{S.qsSession}</h3>
      {session.length === 0
        ? <p className="muted">{S.qsSessionEmpty}</p>
        : (
          <ul className="qs__session">
            {session.map((c) => (
              <li key={c.key}>
                <span className="qs__session-name">{c.title}</span>
                <span className={c.delta > 0 ? 'delta delta--plus' : 'delta delta--minus'}>{fmtDelta(c.delta)}</span>
                <span className="muted">{S.qsAvailable}: {qty(c.available)}</span>
              </li>
            ))}
          </ul>
        )}
    </aside>
  );
}
