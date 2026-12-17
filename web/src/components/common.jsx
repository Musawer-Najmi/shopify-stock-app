import { useRef } from 'react';
import { S } from '../strings.js';
import { LOCATIONS } from '../locations.js';
import Message from './Message.jsx';

export function Segmented({ options, value, onChange, label, disabled }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" className="segmented__btn" disabled={disabled} aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.name}
        </button>
      ))}
    </div>
  );
}

export const LocationSwitch = (props) => <Segmented options={LOCATIONS} label={S.locationLabel} {...props} />;

export const locationName = (id) => LOCATIONS.find((l) => l.id === id)?.name ?? '';

/** Loading and error states of a useLoad result; null once data is there. */
export function loadState({ data, error, reload }) {
  if (data) return null;
  if (!error) return <p className="muted" role="status">{S.loadingShort}</p>;
  if (error.status === 401) return <Message title={S.unauthorizedTitle} body={S.unauthorizedBody} />;
  if (error.status === 404) return <Message title={S.notFoundTitle} body={S.notFoundBody} />;
  return <Message title={S.loadFailed} body={S.errorBody} action={<button type="button" className="btn" onClick={reload}>{S.retry}</button>} />;
}

/** Message line plus a Retry button while a save is unconfirmed. */
export function SaveStatus({ saver }) {
  return (
    <div className="save-status">
      <p className={`note note--${saver.msg.tone}`} role="status">{saver.msg.text}</p>
      {saver.phase === 'retry' && <button type="button" className="btn" onClick={() => saver.save()}>{S.retryShort}</button>}
    </div>
  );
}

/** A button that asks first. */
export function ConfirmButton({ children, title, body, confirm, onConfirm, disabled, className = 'btn' }) {
  const ref = useRef(null);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => ref.current?.showModal()}>{children}</button>
      <dialog ref={ref} className="dialog">
        <h2>{title}</h2>
        <p className="muted">{body}</p>
        <div className="dialog__actions">
          <button type="button" className="btn btn--secondary" autoFocus onClick={() => ref.current?.close()}>{S.cancel}</button>
          <button type="button" className="btn" onClick={() => { ref.current?.close(); onConfirm(); }}>{confirm}</button>
        </div>
      </dialog>
    </>
  );
}

/** Whole-number input that may be empty while typing. */
export function QtyInput({ value, onChange, label, disabled, min = 0 }) {
  return (
    <input
      className="input qty" type="number" inputMode="numeric" min={min} step="1" aria-label={label} disabled={disabled}
      value={value} onChange={(e) => onChange(e.target.value === '' ? '' : Math.max(min, Math.trunc(Number(e.target.value))))}
    />
  );
}
