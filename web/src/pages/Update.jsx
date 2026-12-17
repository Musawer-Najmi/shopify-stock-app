import { useState } from 'react';
import { S } from '../strings.js';
import { loadLocation, saveLocation } from '../locations.js';
import { useSave } from '../hooks.js';
import { fmtDelta } from '../packLogic.js';
import ProductPicker from '../components/ProductPicker.jsx';
import { ConfirmButton, LocationSwitch, QtyInput, SaveStatus, Segmented } from '../components/common.jsx';

const MODES = [{ id: 'add', name: S.modeAdd }, { id: 'subtract', name: S.modeSubtract }, { id: 'set', name: S.modeSet }];

export default function Update() {
  const [location, setLocation] = useState(loadLocation);
  const [mode, setMode] = useState('add');
  const [items, setItems] = useState([]);
  const [note, setNote] = useState('');
  const saver = useSave();

  const change = (p) => setItems((list) => list.map((x) => (x.variantId === p.variantId ? p : x)));
  const onPick = (v) => setItems((list) => {
    const hit = list.find((x) => x.variantId === v.variantId);
    return hit
      ? list.map((x) => (x === hit ? { ...x, qty: (Number(x.qty) || 0) + 1 } : x))
      : [...list, { ...v, qty: 1 }];
  });

  const deltaOf = (x) => (mode === 'set' ? (x.onHand == null ? null : x.qty - x.onHand) : mode === 'add' ? x.qty : -x.qty);
  const ready = items.length > 0 && items.every((x) => x.qty !== '' && (mode === 'set' || x.qty > 0));

  const save = () => saver.save('/api/inventory/update', {
      locationId: location, mode, note: note.trim() || null,
      lines: items.map((x) => ({ variantId: x.variantId, inventoryItemId: x.inventoryItemId, title: x.title, sku: x.sku, qty: x.qty })),
  }, (res) => {
    setItems([]);
    setNote('');
    saver.say(S.savedChanges(res.changed), 'ok');
  });

  return (
    <section>
      <header className="page-head">
        <h1>{S.updateTitle}</h1>
        <p className="muted">{S.updateSubtitle}</p>
      </header>

      <div className="toolbar">
        {/* on-hand numbers belong to one location, so switching starts a new list */}
        <LocationSwitch value={location} disabled={saver.busy} onChange={(id) => { saveLocation(id); setLocation(id); setItems([]); }} />
        <Segmented options={MODES} value={mode} onChange={setMode} label={S.modeLabel} disabled={saver.busy} />
      </div>

      <ProductPicker location={location} onPick={onPick} disabled={saver.busy} />

      {items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{S.colProduct}</th>
                <th scope="col">{S.colSku}</th>
                <th scope="col" className="num">{S.qsAvailable}</th>
                <th scope="col" className="num">{S.onHand}</th>
                <th scope="col" className="num">{mode === 'set' ? S.colSetOnHand : S.colQty}</th>
                <th scope="col" className="num">{S.colChange}</th>
                <th scope="col" className="num">{S.colAvailableAfter}</th>
                <th scope="col"><span className="sr-only">{S.remove}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((x) => {
                const d = x.qty === '' ? null : deltaOf(x);
                return (
                  <tr key={x.variantId}>
                    <td>{x.title}</td>
                    <td>{x.sku}</td>
                    <td className="num">{x.available ?? S.unknownQty}</td>
                    <td className="num">{x.onHand ?? S.unknownQty}</td>
                    <td className="num"><QtyInput label={`${S.colQty} ${x.title}`} value={x.qty} disabled={saver.busy} onChange={(qty) => change({ ...x, qty })} /></td>
                    <td className="num">{d == null ? S.unknownQty : d === 0 ? '0' : <span className={d > 0 ? 'delta delta--plus' : 'delta delta--minus'}>{fmtDelta(d)}</span>}</td>
                    <td className="num">{d == null || x.available == null ? S.unknownQty : x.available + d}</td>
                    <td className="num"><button type="button" className="link" disabled={saver.busy} onClick={() => setItems((l) => l.filter((y) => y !== x))}>{S.remove}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {items.length > 0 && (
        <div className="action-bar">
          <label className="field grow">
            <span className="field__label">{S.qsNote}</span>
            <input className="input" maxLength={200} value={note} disabled={saver.busy} onChange={(e) => setNote(e.target.value)} />
          </label>
          <ConfirmButton title={S.updateConfirmTitle} body={S.updateConfirmBody(mode, items.length)} confirm={S.qsSave} disabled={saver.busy || !ready} onConfirm={save}>
            {saver.phase === 'saving' ? S.saving : S.saveChanges}
          </ConfirmButton>
        </div>
      )}
      <SaveStatus saver={saver} />
    </section>
  );
}
