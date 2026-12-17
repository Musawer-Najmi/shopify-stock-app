import { useRef, useState } from 'react';
import { getJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { useSave } from '../hooks.js';
import { beepError } from '../sound.js';
import { groupDuplicates, toFix } from '../labelLogic.js';
import { csv } from '../stocktakeLogic.js';
import { ConfirmButton, SaveStatus } from './common.jsx';

const CHUNK = 25; // variants per request, inside the Worker's limits
const SHOWN = 50; // groups drawn at once
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Finds barcodes shared by several products and gives all but one of each a new code. */
export default function Duplicates({ onFixed }) {
  const [items, setItems] = useState(null); // null until a check has finished
  const [checked, setChecked] = useState(null); // products read so far while checking
  const [keepers, setKeepers] = useState({});
  const [error, setError] = useState('');
  const scan = useRef({ items: [], after: null, count: 0 });
  const saver = useSave();

  // resumes from the last page read if it failed
  const check = async () => {
    setError('');
    setItems(null);
    const s = scan.current;
    setChecked(s.count);
    try {
      do {
        let page;
        for (let tries = 1; !page; tries++) {
          try {
            page = await getJson(`/api/barcodes/all${s.after ? `?after=${encodeURIComponent(s.after)}` : ''}`);
          } catch (e) {
            if (tries === 3) throw e;
            await wait(3000); // Shopify rate limit
          }
        }
        s.items.push(...page.items);
        s.count += page.scanned;
        s.after = page.next;
        setChecked(s.count);
      } while (s.after);
      setItems(s.items);
      setKeepers({});
      scan.current = { items: [], after: null, count: 0 };
    } catch (e) {
      beepError();
      setError(errorText(e));
    }
    setChecked(null);
  };

  const groups = items ? groupDuplicates(items) : [];

  const fix = (list) => {
    const todo = toFix(list, keepers);
    const known = items;
    const done = [];
    const next = (from) => saver.save('/api/barcodes/fix', { items: todo.slice(from, from + CHUNK) }, (res) => {
      done.push(...res.assigned);
      const moved = new Map(res.assigned.map((a) => [a.variantId, a.barcode]));
      const batch = todo.slice(from, from + CHUNK);
      setItems((all) => all.map((i) => {
        const gone = batch.filter((t) => t.variantId === i.variantId).map((t) => t.code);
        return gone.length && moved.has(i.variantId) ? { ...i, codes: i.codes.map((c) => (gone.includes(c) ? moved.get(i.variantId) : c)) } : i;
      }));
      if (from + CHUNK < todo.length) { next(from + CHUNK); return; }
      const fixed = [...new Map(done.map((a) => [a.variantId, a])).values()];
      saver.say(S.barcodesCreated(fixed.length), 'ok');
      onFixed(fixed.map((a) => ({ ...known.find((i) => i.variantId === a.variantId), barcode: a.barcode })));
    });
    next(0);
  };

  const exportCsv = () => {
    const rows = [['Barcode', 'Product', 'SKU', 'Status', 'Stock'], ...groups.flatMap((g) => g.items.map((i) => [g.code, i.title, i.sku, i.status, i.stock]))];
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv(rows)], { type: 'text/csv;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: 'duplicate-barcodes.csv' }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <p className="muted">{S.dupHint}</p>
      <div className="toolbar">
        <button type="button" className="btn" disabled={checked != null || saver.busy} onClick={check}>{S.dupCheck}</button>
        {groups.length > 0 && <button type="button" className="btn btn--secondary" onClick={exportCsv}>{S.exportCsv}</button>}
      </div>
      {checked != null && <p className="banner" role="status">{S.dupChecking(checked)}</p>}
      <p className="note note--error" role="status">{error}</p>

      {items && (groups.length === 0
        ? <p className="muted">{S.dupNone}</p>
        : (
          <>
            <div className="action-bar">
              <span className="line__title">{S.dupFound(groups.length)}</span>
              <ConfirmButton title={S.dupTitle} body={S.dupBody(toFix(groups, keepers).length)} confirm={S.dupFixAll} disabled={saver.busy} onConfirm={() => fix(groups)}>{S.dupFixAll}</ConfirmButton>
            </div>
            {groups.slice(0, SHOWN).map((g) => (
              <div key={g.code} className="card">
                <p className="line__title">{g.code}</p>
                <ul className="plain">
                  {g.items.map((i) => (
                    <li key={i.variantId}>
                      <label className="sync-row">
                        <input type="radio" className="check" name={`keep-${g.code}`} disabled={saver.busy} checked={(keepers[g.code] ?? g.items[0].variantId) === i.variantId}
                          onChange={() => setKeepers((k) => ({ ...k, [g.code]: i.variantId }))} />
                        <span className="grow">{i.title} <span className="muted">{i.sku}</span></span>
                        <span className="muted">{S.dupStock(i.stock, i.status)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <ConfirmButton className="btn btn--secondary" title={S.dupTitle} body={S.dupBody(g.items.length - 1)} confirm={S.dupFix(g.items.length - 1)} disabled={saver.busy} onConfirm={() => fix([g])}>
                  {S.dupFix(g.items.length - 1)}
                </ConfirmButton>
              </div>
            ))}
            {groups.length > SHOWN && <p className="muted">{S.dupMore(groups.length - SHOWN)}</p>}
          </>
        ))}
      <SaveStatus saver={saver} />
    </>
  );
}
