import { useRef, useState } from 'react';
import { getJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { normalizeCode } from '../scan.js';
import { beepError, beepOk } from '../sound.js';
import ScanField from './ScanField.jsx';

/**
 * Scan a barcode or type a name/SKU. An exact code adds the product at once; anything else
 * lists matches to click. intercept(code) may claim a code (a bin label) before the lookup.
 */
export default function ProductPicker({ location, onPick, intercept, label = S.pickLabel, placeholder = S.pickPlaceholder, disabled }) {
  const [results, setResults] = useState(null);
  const [note, setNote] = useState('');
  const scanRef = useRef(null);
  const queue = useRef(Promise.resolve()); // fast scans are added in the order they were made
  const at = `location=${encodeURIComponent(location)}`;

  const fail = (text) => { beepError(); setNote(text); };
  const pick = (v) => { setResults(null); setNote(''); beepOk(); onPick(v); scanRef.current?.focus(); };

  const find = async (code) => {
    setNote('');
    setResults(null);
    if (intercept?.(code)) return;
    try {
      pick(await getJson(`/api/variants/lookup?code=${encodeURIComponent(code)}&${at}`));
    } catch (e) {
      if (e.status !== 404 && e.status !== 409) return fail(errorText(e));
      try {
        const { items } = await getJson(`/api/variants/search?q=${encodeURIComponent(code)}&${at}`);
        if (!items.length) return fail(S.qsNotFound);
        setResults(items);
        if (e.status === 409) fail(S.ambiguousCode);
      } catch (e2) {
        fail(errorText(e2));
      }
    }
  };

  const onScan = (raw) => {
    const code = normalizeCode(raw);
    if (!code) return;
    if (disabled) return fail(S.scanLocked);
    queue.current = queue.current.then(() => find(code)).catch(() => {});
  };

  return (
    <div className="picker">
      <ScanField ref={scanRef} label={label} placeholder={placeholder} onScan={onScan} />
      <p className="note note--error" role="status">{note}</p>
      {results && (
        <ul className="picker__results">
          {results.map((v) => (
            <li key={v.variantId}>
              <button type="button" className="row picker__row" onClick={() => pick(v)}>
                <span className="picker__title">{v.title}</span>
                <span className="row__meta">{v.sku}</span>
                <span className="row__meta">{S.qsAvailable}: {v.available ?? S.unknownQty} · {S.onHand}: {v.onHand ?? S.unknownQty}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
