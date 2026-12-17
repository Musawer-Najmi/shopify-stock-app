import { useEffect, useState } from 'react';
import { getJson, postJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { loadLocation } from '../locations.js';
import { useSave } from '../hooks.js';
import ProductPicker from '../components/ProductPicker.jsx';
import PrintLabels from '../components/PrintLabels.jsx';
import Duplicates from '../components/Duplicates.jsx';
import { ConfirmButton, QtyInput, SaveStatus, Segmented } from '../components/common.jsx';

const TABS = [{ id: 'missing', name: S.tabMissing }, { id: 'duplicates', name: S.tabDuplicates }, { id: 'print', name: S.tabPrint }];
const MAX = 50;

export default function Barcodes() {
  const [tab, setTab] = useState('missing');
  const [q, setQ] = useState('');
  const [items, setItems] = useState(null);
  const [next, setNext] = useState(null);
  const [checked, setChecked] = useState(() => new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [labels, setLabels] = useState([]);
  const saver = useSave();

  const search = async (after) => {
    setLoading(true);
    setError('');
    try {
      const data = await getJson(`/api/barcodes/missing?q=${encodeURIComponent(q)}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      setItems((list) => (after ? [...list, ...data.items] : data.items));
      setNext(data.next);
      if (!after) setChecked(new Set());
    } catch (e) {
      setError(errorText(e));
    }
    setLoading(false);
  };

  const toggle = (id) => setChecked((s) => {
    const n = new Set(s);
    if (!n.delete(id) && n.size < MAX) n.add(id);
    return n;
  });

  const [prices, setPrices] = useState({});

  const addLabel = (label) => setLabels((list) => {
    const hit = list.find((l) => l.variantId === label.variantId);
    if (!hit) return [...list, label];
    return list.map((l) => (l !== hit ? l : l.code === label.code ? { ...l, copies: (Number(l.copies) || 0) + 1 } : label));
  });

  const unpriced = labels.filter((l) => !(l.variantId in prices)).map((l) => l.variantId);
  const wanted = unpriced.slice(0, 250).join();
  useEffect(() => {
    if (!wanted) return;
    const ids = wanted.split(',');
    postJson('/api/barcodes/prices', { variantIds: ids })
      .then((r) => setPrices((p) => ({ ...p, ...Object.fromEntries(ids.map((id) => [id, r.items[id] ? { ...r.items[id], currency: r.currency } : {}])) })))
      .catch((e) => setError(S.pricesFailed(errorText(e))));
  }, [wanted]);

  // a fixed product needs a fresh label for every unit that still carries the old code
  const onFixed = (list) => {
    for (const i of list) addLabel({ variantId: i.variantId, code: i.barcode, title: i.title, sub: i.sku, copies: Math.min(Math.max(i.stock, 1), 200) });
    if (list.length) setTab('print');
  };

  const create = () => saver.save('/api/barcodes', { variantIds: [...checked] }, (res) => {
    for (const a of res.assigned) {
      const item = items.find((i) => i.variantId === a.variantId);
      addLabel({ variantId: a.variantId, code: a.barcode, title: item?.title, sub: item?.sku, copies: 1 });
    }
    setItems((list) => list.filter((i) => !checked.has(i.variantId)));
    setChecked(new Set());
    saver.say(S.barcodesCreated(res.assigned.length), 'ok');
    if (res.assigned.length) setTab('print');
  });

  const onPick = (v) => {
    if (!v.barcodes[0]) { setError(S.noBarcodeYet(v.title)); return; }
    setError('');
    addLabel({ variantId: v.variantId, code: v.barcodes[0], title: v.title, sub: v.sku, copies: 1 });
  };

  return (
    <section>
      <header className="page-head">
        <h1>{S.barcodesTitle}</h1>
        <p className="muted">{S.barcodesSubtitle}</p>
      </header>
      <div className="toolbar"><Segmented options={TABS} value={tab} onChange={setTab} label={S.barcodesTitle} /></div>
      <p className="note note--error" role="status">{error}</p>

      {tab === 'missing' && (
        <>
          <form className="form-row" onSubmit={(e) => { e.preventDefault(); search(); }}>
            <label className="field grow">
              <span className="field__label">{S.barcodeFilter}</span>
              <input className="input" maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <button type="submit" className="btn" disabled={loading || saver.busy}>{loading ? S.loadingShort : S.findMissing}</button>
          </form>
          {items && items.length === 0 && !next && <p className="muted">{S.noneMissing}</p>}
          {items && items.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th scope="col"><span className="sr-only">{S.select}</span></th><th scope="col">{S.colProduct}</th><th scope="col">{S.colSku}</th></tr></thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.variantId}>
                      <td><input type="checkbox" className="check" aria-label={`${S.select} ${i.title}`} checked={checked.has(i.variantId)} disabled={saver.busy} onChange={() => toggle(i.variantId)} /></td>
                      <td>{i.title}</td>
                      <td>{i.sku}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {items && (
            <div className="action-bar">
              <button type="button" className="btn btn--secondary" disabled={saver.busy || !items.length} onClick={() => setChecked(new Set(items.slice(0, MAX).map((i) => i.variantId)))}>{S.selectFirst(Math.min(MAX, items.length))}</button>
              {next && <button type="button" className="btn btn--secondary" disabled={loading} onClick={() => search(next)}>{S.loadMore}</button>}
              <ConfirmButton title={S.createBarcodesTitle} body={S.createBarcodesBody(checked.size)} confirm={S.createBarcodes(checked.size)} disabled={saver.busy || !checked.size} onConfirm={create}>
                {S.createBarcodes(checked.size)}
              </ConfirmButton>
            </div>
          )}
        </>
      )}

      <div hidden={tab !== 'duplicates'}><Duplicates onFixed={onFixed} /></div>

      {tab === 'print' && (
        <>
          <ProductPicker location={loadLocation()} onPick={onPick} />
          {labels.length > 0 && (
            <div className="card">
              <ul className="plain">
                {labels.map((l) => (
                  <li key={l.variantId} className="sync-row">
                    <span className="grow">{l.title} <span className="muted">{l.code}</span></span>
                    <QtyInput label={`${S.copies} ${l.title}`} value={l.copies} onChange={(copies) => setLabels((list) => list.map((x) => (x === l ? { ...l, copies } : x)))} />
                    <button type="button" className="link" onClick={() => setLabels((list) => list.filter((x) => x !== l))}>{S.remove}</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <PrintLabels designer disabled={unpriced.length > 0} labels={labels.map((l) => ({ ...l, ...prices[l.variantId] }))} />
        </>
      )}
      <SaveStatus saver={saver} />
    </section>
  );
}
