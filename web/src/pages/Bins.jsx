import { useState } from 'react';
import { getJson, postJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { loadLocation, saveLocation } from '../locations.js';
import { useLoad, useSave } from '../hooks.js';
import { beepError, beepOk } from '../sound.js';
import ProductPicker from '../components/ProductPicker.jsx';
import PrintLabels from '../components/PrintLabels.jsx';
import Message from '../components/Message.jsx';
import { ConfirmButton, LocationSwitch, QtyInput, SaveStatus, loadState, locationName } from '../components/common.jsx';

const at = (location) => `location=${encodeURIComponent(location)}`;

export function BinList() {
  const [location, setLocation] = useState(loadLocation);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [product, setProduct] = useState(null); // { title, onHand, loose, bins }
  const bins = useLoad(`/api/bins?${at(location)}`);
  const sync = useLoad(`/api/bins/out-of-sync?${at(location)}`);
  const saver = useSave();

  const create = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await postJson('/api/bins', { locationId: location, code });
      beepOk();
      setCode('');
      bins.reload();
    } catch (err) {
      beepError();
      setError(errorText(err));
    }
  };

  const openBin = (scanned) => {
    const bin = bins.data?.bins.find((b) => b.code === scanned.toUpperCase());
    if (!bin) return false;
    window.location.hash = `#/bins/${bin.id}`;
    return true;
  };

  const showProduct = async (v) => {
    setError('');
    try {
      const info = await getJson(`/api/bins/product?variantId=${encodeURIComponent(v.variantId)}&inventoryItemId=${encodeURIComponent(v.inventoryItemId)}&${at(location)}`);
      setProduct({ title: v.title, ...info });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const lower = async (item, bin) => {
    const qty = Math.min(bin.qty, item.inBins - Math.max(item.onHand, 0));
    saver.save(`/api/bins/${bin.binId}/move`, { variantId: item.variantId, qty, toBinId: null }, () => {
      bins.reload();
      sync.reload();
    });
  };

  return (
    <section>
      <header className="page-head">
        <h1>{S.binsTitle}</h1>
        <p className="muted">{S.binsSubtitle}</p>
      </header>
      <div className="toolbar">
        <LocationSwitch value={location} onChange={(id) => { saveLocation(id); setLocation(id); setProduct(null); }} />
      </div>

      <ProductPicker location={location} intercept={openBin} onPick={showProduct} label={S.binsFindLabel} placeholder={S.binsFindPlaceholder} />

      {product && (
        <div className="card">
          <p className="line__title">{product.title}</p>
          <p className="muted">{S.onHand}: {product.onHand ?? S.unknownQty} · {S.notInBin}: {product.loose ?? S.unknownQty}</p>
          <ul className="chips">
            {product.bins.map((b) => <li key={b.binId}><a className="badge" href={`#/bins/${b.binId}`}>{b.code}: {b.qty}</a></li>)}
          </ul>
        </div>
      )}

      {sync.data?.items.length > 0 && (
        <div className="card card--warn">
          <h2>{S.outOfSync}</h2>
          <p className="muted">{S.outOfSyncBody}</p>
          <ul className="plain">
            {sync.data.items.map((item) => (
              <li key={item.variantId} className="sync-row">
                <span className="grow">{item.title} · {S.outOfSyncRow(item.inBins, item.onHand)}</span>
                {item.bins.map((b) => (
                  <button key={b.binId} type="button" className="btn btn--secondary" disabled={saver.busy} onClick={() => lower(item, b)}>
                    {S.lowerBin(b.code, Math.min(b.qty, item.inBins - Math.max(item.onHand, 0)))}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      <SaveStatus saver={saver} />

      <form className="form-row" onSubmit={create}>
        <label className="field">
          <span className="field__label">{S.binCode}</span>
          <input className="input" maxLength={20} placeholder="A-01" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <button type="submit" className="btn" disabled={!code.trim()}>{S.binAdd}</button>
      </form>
      <p className="note note--error" role="status">{error}</p>

      {loadState(bins) ?? (bins.data.bins.length === 0
        ? <Message title={S.binsEmpty} body={S.binsEmptyBody} />
        : (
          <>
            <ul className="rows">
              {bins.data.bins.map((b) => (
                <li key={b.id}>
                  <a className="row" href={`#/bins/${b.id}`}>
                    <span className="row__name order-number">{b.code}</span>
                    <span className="row__meta">{S.items(b.units)}</span>
                  </a>
                </li>
              ))}
            </ul>
            <PrintLabels labels={bins.data.bins.map((b) => ({ code: b.code, copies: 1 }))} />
          </>
        ))}
    </section>
  );
}

function BinRow({ item, bin, others, reload }) {
  const [qty, setQty] = useState(item.qty);
  const [target, setTarget] = useState('');
  const saver = useSave();

  const move = () => saver.save(`/api/bins/${bin.id}/move`, { variantId: item.variant_id, qty, toBinId: target ? Number(target) : null }, reload);

  return (
    <tr>
      <td>{item.title}<SaveStatus saver={saver} /></td>
      <td>{item.sku}</td>
      <td className="num">{item.qty}</td>
      <td className="num"><QtyInput min={1} label={`${S.colQty} ${item.title}`} value={qty} disabled={saver.busy} onChange={setQty} /></td>
      <td>
        <select className="input" aria-label={S.moveTo} value={target} disabled={saver.busy} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{S.takeOut}</option>
          {others.map((b) => <option key={b.id} value={b.id}>{S.moveToBin(b.code)}</option>)}
        </select>
      </td>
      <td className="num"><button type="button" className="btn btn--secondary" disabled={saver.busy || !(qty > 0 && qty <= item.qty)} onClick={move}>{S.move}</button></td>
    </tr>
  );
}

export function BinDetail({ id }) {
  const load = useLoad(`/api/bins/${id}`);
  const bin = load.data;
  const all = useLoad(bin ? `/api/bins?${at(bin.locationId)}` : null);
  const [adding, setAdding] = useState([]);
  const saver = useSave();
  const [error, setError] = useState('');

  if (!bin) return loadState(load);

  const remove = async () => {
    try {
      await postJson(`/api/bins/${bin.id}/delete`, {});
    } catch (e) {
      if (e.status !== 404) { beepError(); setError(errorText(e)); return; } // 404: already deleted
    }
    beepOk();
    window.location.hash = '#/bins';
  };
  const units = bin.items.reduce((n, i) => n + i.qty, 0);

  const onPick = (v) => setAdding((list) => {
    const hit = list.find((x) => x.variantId === v.variantId);
    return hit ? list.map((x) => (x === hit ? { ...x, qty: (Number(x.qty) || 0) + 1 } : x)) : [...list, { ...v, qty: 1 }];
  });
  const put = () => saver.save(`/api/bins/${bin.id}/put`, {
      lines: adding.map((x) => ({ variantId: x.variantId, inventoryItemId: x.inventoryItemId, title: x.title, sku: x.sku, qty: x.qty })),
  }, () => {
    setAdding([]);
    saver.say(S.binSaved, 'ok');
    load.reload();
  });

  return (
    <section>
      <a className="link pack__back" href="#/bins">{S.binsBack}</a>
      <header className="page-head page-head--split">
        <div>
          <h1 className="order-number">{bin.code}</h1>
          <p className="muted">{locationName(bin.locationId)}</p>
        </div>
        <ConfirmButton className="btn btn--secondary" title={S.binDeleteTitle(bin.code)} body={S.binDeleteBody(units)} confirm={S.binDelete} disabled={saver.busy} onConfirm={remove}>
          {S.binDelete}
        </ConfirmButton>
      </header>
      <p className="note note--error" role="status">{error}</p>

      <ProductPicker location={bin.locationId} onPick={onPick} label={S.putAwayLabel} disabled={saver.busy} />
      {adding.length > 0 && (
        <div className="card">
          <ul className="plain">
            {adding.map((x) => (
              <li key={x.variantId} className="sync-row">
                <span className="grow">{x.title}</span>
                <QtyInput min={1} label={`${S.colQty} ${x.title}`} value={x.qty} disabled={saver.busy} onChange={(qty) => setAdding((l) => l.map((y) => (y === x ? { ...x, qty } : y)))} />
                <button type="button" className="link" disabled={saver.busy} onClick={() => setAdding((l) => l.filter((y) => y !== x))}>{S.remove}</button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn" disabled={saver.busy || !adding.every((x) => x.qty > 0)} onClick={put}>{S.putInto(bin.code)}</button>
        </div>
      )}
      <SaveStatus saver={saver} />

      {bin.items.length === 0
        ? <p className="muted">{S.binEmpty}</p>
        : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{S.colProduct}</th>
                  <th scope="col">{S.colSku}</th>
                  <th scope="col" className="num">{S.colInBin}</th>
                  <th scope="col" className="num">{S.colQty}</th>
                  <th scope="col">{S.moveTo}</th>
                  <th scope="col"><span className="sr-only">{S.move}</span></th>
                </tr>
              </thead>
              <tbody>
                {bin.items.map((item) => (
                  <BinRow key={`${item.variant_id}-${item.qty}`} item={item} bin={bin} reload={load.reload} others={(all.data?.bins ?? []).filter((b) => b.id !== bin.id)} />
                ))}
              </tbody>
            </table>
          </div>
        )}

      <PrintLabels labels={[{ code: bin.code, copies: 1 }]} />
    </section>
  );
}
