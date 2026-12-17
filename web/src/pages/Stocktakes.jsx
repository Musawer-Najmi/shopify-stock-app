import { useEffect, useMemo, useRef, useState } from 'react';
import { getJson, postJson } from '../api.js';
import { S, errorText } from '../strings.js';
import { loadLocation } from '../locations.js';
import { fmtTime } from '../historyFormat.js';
import { fmtDelta } from '../packLogic.js';
import { normalizeCode } from '../scan.js';
import { TABS, differences, matchCode, search, toCsv, totals } from '../stocktakeLogic.js';
import { useLoad, useSave } from '../hooks.js';
import { beepError, beepOk } from '../sound.js';
import ScanField from '../components/ScanField.jsx';
import Message from '../components/Message.jsx';
import { ConfirmButton, LocationSwitch, QtyInput, SaveStatus, Segmented, loadState, locationName } from '../components/common.jsx';

const PAGE_SIZE = 50;
const Delta = ({ n }) => (n === 0 ? '0' : <span className={n > 0 ? 'delta delta--plus' : 'delta delta--minus'}>{fmtDelta(n)}</span>);

export function StocktakeList() {
  const load = useLoad('/api/stocktakes');
  const [location, setLocation] = useState(loadLocation);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { id } = await postJson('/api/stocktakes', { locationId: location, name });
      window.location.hash = `#/stocktakes/${id}`;
    } catch (err) {
      beepError();
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <section>
      <header className="page-head">
        <h1>{S.stocktakeTitle}</h1>
        <p className="muted">{S.stocktakeSubtitle}</p>
      </header>
      <form className="form-row" onSubmit={create}>
        <label className="field grow">
          <span className="field__label">{S.stocktakeName}</span>
          <input className="input" maxLength={100} placeholder={S.stocktakeNamePlaceholder} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <LocationSwitch value={location} onChange={setLocation} />
        <button type="submit" className="btn" disabled={busy || !name.trim()}>{S.stocktakeStart}</button>
      </form>
      <p className="note note--error" role="status">{error}</p>

      {loadState(load) ?? (load.data.stocktakes.length === 0
        ? <Message title={S.stocktakeEmpty} body={S.stocktakeEmptyBody} />
        : (
          <ul className="rows">
            {load.data.stocktakes.map((s) => (
              <li key={s.id}>
                <a className="row" href={`#/stocktakes/${s.id}`}>
                  <span className="row__name">{s.name}</span>
                  <span className="row__meta">{locationName(s.location_id)} · {fmtTime(s.created_at)}</span>
                  <span className="row__meta">{S.items(s.units)}</span>
                  <span className="badge">{S.stocktakeStatus[s.status]}</span>
                </a>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

function Pager({ page, count, onPage }) {
  const pages = Math.ceil(count / PAGE_SIZE);
  if (pages < 2) return null;
  return (
    <div className="action-bar">
      <span className="muted">{S.pageOf(page + 1, pages)}</span>
      <button type="button" className="btn btn--secondary" disabled={page === 0} onClick={() => onPage(page - 1)}>{S.previous}</button>
      <button type="button" className="btn btn--secondary" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>{S.next}</button>
    </div>
  );
}

/** Differences against live On hand, then the update. */
function Review({ st, lines, onSkip, onDone, onBack }) {
  const [live, setLive] = useState(null);
  const [zero, setZero] = useState(Boolean(st.zero_uncounted));
  const [page, setPage] = useState(0);
  const [left, setLeft] = useState(null);
  const [error, setError] = useState('');
  const changed = useRef(0);
  const saver = useSave();
  const applying = st.status === 'applying';

  useEffect(() => {
    (async () => {
      const ids = lines.filter((l) => l.counted != null || (l.expected ?? 0) !== 0).map((l) => l.variant_id);
      const onHand = {};
      try {
        for (let i = 0; i < ids.length; i += 500) {
          Object.assign(onHand, (await postJson(`/api/stocktakes/${st.id}/levels`, { variantIds: ids.slice(i, i + 500) })).onHand);
        }
        setLive(onHand);
      } catch (e) {
        beepError();
        setError(errorText(e));
      }
    })();
  }, []);

  // the server updates one batch per request
  const apply = () => saver.save(`/api/stocktakes/${st.id}/apply`, { zeroUncounted: zero }, (res) => {
    changed.current += res.changed;
    if (res.remaining > 0) { setLeft(res.remaining); apply(); return; }
    onDone(changed.current);
  });

  if (error) return <Message title={S.loadFailed} body={error} action={<button type="button" className="btn" onClick={onBack}>{S.backToCount}</button>} />;
  if (!live) return <p className="muted" role="status">{S.checkingStock}</p>;

  const rows = differences(lines, live, zero);
  const sum = totals(rows);
  const uncounted = lines.filter(TABS.todo).length;
  const busy = saver.busy;

  return (
    <>
      {!applying && <button type="button" className="link" disabled={busy} onClick={onBack}>{S.backToCount}</button>}
      <div className="card">
        <p className="line__title">{S.reviewSummary(sum.products, sum.shortage, sum.surplus)}</p>
        {uncounted > 0 && (
          <div className="toolbar">
            <span className="muted">{S.uncountedAsk(uncounted)}</span>
            <Segmented label={S.uncountedLabel} value={zero ? 'zero' : 'keep'} disabled={busy || applying || !st.loaded} onChange={(v) => { setZero(v === 'zero'); setPage(0); }}
              options={[{ id: 'keep', name: S.leaveUnchanged }, { id: 'zero', name: S.setToZero }]} />
          </div>
        )}
      </div>

      {rows.length === 0
        ? <p className="muted">{S.noDifferences}</p>
        : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{S.colProduct}</th>
                  <th scope="col">{S.colSku}</th>
                  <th scope="col" className="num">{S.onHand}</th>
                  <th scope="col" className="num">{S.colCounted}</th>
                  <th scope="col" className="num">{S.colDifference}</th>
                  <th scope="col"><span className="sr-only">{S.remove}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((r) => (
                  <tr key={r.variant_id} className={r.skipped ? 'skipped' : undefined}>
                    <td>{r.title}{r.moved && <p className="warn">{S.stockMoved(r.expected, r.onHand)}</p>}</td>
                    <td>{r.sku}</td>
                    <td className="num">{r.onHand}</td>
                    <td className="num">{r.counted ?? S.notCounted}</td>
                    <td className="num"><Delta n={r.delta} /></td>
                    <td className="num"><button type="button" className="link" disabled={busy || Boolean(r.applied)} onClick={() => onSkip(r, !r.skipped)}>{r.skipped ? S.restore : S.remove}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      <Pager page={page} count={rows.length} onPage={setPage} />

      {left != null && saver.phase === 'saving' && <p className="banner" role="status">{S.updatingLeft(left)}</p>}
      <div className="action-bar">
        <ConfirmButton title={S.stocktakeApplyTitle} body={S.stocktakeApplyBody(sum.products, zero ? uncounted : 0)} confirm={S.stocktakeApply} disabled={busy} onConfirm={apply}>
          {busy ? S.saving : applying ? S.resumeUpdate : S.stocktakeApply}
        </ConfirmButton>
      </div>
      <SaveStatus saver={saver} />
    </>
  );
}

export function StocktakeDetail({ id }) {
  const [st, setSt] = useState(null);
  const [lines, setLines] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(null); // products fetched so far while loading from Shopify
  const [note, setNote] = useState({ text: '', tone: '' });
  const [last, setLast] = useState(null); // variant_id of the latest scan
  const [choices, setChoices] = useState([]);
  const [tab, setTab] = useState('todo');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [review, setReview] = useState(false);
  const linesRef = useRef([]);
  const queue = useRef(Promise.resolve()); // counts are totals, so they must arrive in order
  const scanRef = useRef(null);
  const started = useRef(false);

  const update = (next) => { linesRef.current = next; setLines(next); };
  const fetchAll = async () => {
    try {
      const data = await getJson(`/api/stocktakes/${id}`);
      setSt(data);
      update(data.lines);
      setLoadError(null);
      return data;
    } catch (e) {
      setLoadError(e);
      return null;
    }
  };

  const loadProducts = async () => {
    setError('');
    setLoading(0);
    try {
      let after = null;
      do {
        const r = await postJson(`/api/stocktakes/${id}/load`, { after });
        after = r.next;
        setLoading(r.products);
      } while (after);
      await fetchAll();
    } catch (e) {
      beepError();
      setError(errorText(e));
    }
    setLoading(null);
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    fetchAll().then((data) => { if (data && data.status === 'open' && !data.loaded) loadProducts(); });
  }, []);

  const shown = useMemo(() => search(lines.filter(TABS[tab]), query), [lines, tab, query]);

  if (!st) return loadState({ data: null, error: loadError, reload: fetchAll });
  const open = st.status === 'open';
  const lastLine = lines.find((l) => l.variant_id === last);
  const stocked = lines.filter((l) => (l.expected ?? 0) !== 0);
  const units = lines.reduce((n, l) => n + (l.counted ?? 0), 0);

  const send = (body) => {
    queue.current = queue.current
      .then(() => postJson(`/api/stocktakes/${id}/count`, body))
      .then(() => setError(''))
      .catch((e) => { beepError(); setError(S.countNotSaved(errorText(e))); return fetchAll(); });
  };
  const patch = (line, change) => update(linesRef.current.map((l) => (l.variant_id === line.variant_id ? { ...l, ...change } : l)));
  const setCounted = (line, counted) => {
    patch(line, { counted: counted === '' ? null : counted, skipped: 0 });
    send({ variantId: line.variant_id, counted: counted === '' ? null : counted });
  };
  const skip = (line, skipped) => { patch(line, { skipped: skipped ? 1 : 0 }); send({ variantId: line.variant_id, skipped }); };

  const count = (line) => {
    const current = linesRef.current.find((l) => l.variant_id === line.variant_id);
    const counted = (current.counted ?? 0) + 1;
    beepOk();
    setChoices([]);
    setLast(line.variant_id);
    setNote({ text: S.countedNow(current.title, counted), tone: 'ok' });
    setCounted(current, counted);
    scanRef.current?.focus();
  };

  const fail = (text) => { beepError(); setNote({ text, tone: 'error' }); };

  const onScan = async (raw) => {
    const code = normalizeCode(raw);
    if (!code) return;
    if (loading != null) return fail(S.stillLoading);
    setChoices([]);
    const hits = matchCode(linesRef.current, code);
    if (hits.length === 1) return count(hits[0]);
    if (hits.length > 1) { fail(S.ambiguousCode); setChoices(hits.slice(0, 20)); return; }
    // not in the list: a second barcode of a listed product, or a product added after loading
    try {
      const v = await getJson(`/api/variants/lookup?code=${encodeURIComponent(code)}&location=${encodeURIComponent(st.location_id)}`);
      const known = linesRef.current.find((l) => l.variant_id === v.variantId);
      if (known) return count(known);
      if (v.onHand == null) return fail(S.notStockedHere(v.title));
      const line = { variant_id: v.variantId, inventory_item_id: v.inventoryItemId, title: v.title, sku: v.sku, barcode: v.barcodes[0] ?? null, expected: v.onHand, counted: 1, skipped: 0 };
      beepOk();
      update([line, ...linesRef.current]);
      setLast(v.variantId);
      setNote({ text: S.countedNow(v.title, 1), tone: 'ok' });
      send({ variantId: v.variantId, inventoryItemId: v.inventoryItemId, title: v.title, sku: v.sku, expected: v.onHand, counted: 1 });
    } catch (e) {
      fail(e.status === 404 ? S.qsNotFound : errorText(e));
    }
  };

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob(['﻿', toCsv(lines)], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `stocktake-${st.id}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };

  const remove = async () => {
    try {
      await postJson(`/api/stocktakes/${id}/delete`, {});
      window.location.hash = '#/stocktakes';
    } catch (e) {
      beepError();
      setError(errorText(e));
    }
  };

  const startReview = async () => {
    await queue.current;
    await fetchAll();
    setReview(true);
  };

  return (
    <section>
      <a className="link pack__back" href="#/stocktakes">{S.stocktakeBack}</a>
      <header className="page-head page-head--split">
        <div>
          <h1>{st.name}</h1>
          <p className="muted">{locationName(st.location_id)} · {S.stocktakeStatus[st.status]}</p>
        </div>
        <div className="pack__actions">
          <button type="button" className="btn btn--secondary" disabled={!lines.length} onClick={exportCsv}>{S.exportCsv}</button>
          {open && <button type="button" className="btn btn--secondary" disabled={loading != null} onClick={loadProducts}>{S.refreshList}</button>}
          {st.status !== 'applying' && (
            <ConfirmButton className="btn btn--secondary" title={S.stocktakeDeleteTitle} body={S.stocktakeDeleteBody} confirm={S.stocktakeDelete} onConfirm={remove}>{S.stocktakeDelete}</ConfirmButton>
          )}
        </div>
      </header>

      {loading != null && <p className="banner" role="status">{S.loadingProducts(loading)}</p>}
      {open && loading == null && !st.loaded && (
        <div className="banner banner--error" role="alert">
          <span>{S.notFullyLoaded}</span>
          <button type="button" className="btn" onClick={loadProducts}>{S.retryShort}</button>
        </div>
      )}
      <p className="note note--error" role="status">{error}</p>

      {review || st.status === 'applying'
        ? <Review st={st} lines={lines} onSkip={skip} onBack={() => setReview(false)} onDone={async (n) => { await fetchAll(); setReview(false); setNote({ text: S.savedChanges(n), tone: 'ok' }); }} />
        : (
          <>
            {open && (
              <>
                <p className="pack__note">{S.stocktakeHint}</p>
                <ScanField ref={scanRef} label={S.itemScanLabel} placeholder={S.itemScanPlaceholder} onScan={onScan} />
                <p className={`note note--${note.tone}`} role="status">{note.text}</p>
                {choices.length > 0 && (
                  <ul className="picker__results">
                    {choices.map((l) => (
                      <li key={l.variant_id}><button type="button" className="row picker__row" onClick={() => count(l)}><span className="picker__title">{l.title}</span></button></li>
                    ))}
                  </ul>
                )}
                {lastLine && (
                  <div className="card sync-row">
                    <span className="grow line__title">{lastLine.title}</span>
                    <span className="muted">{S.onHand}: {lastLine.expected ?? S.unknownQty}</span>
                    <label className="bin-pick">{S.colCounted}
                      <QtyInput label={`${S.colCounted} ${lastLine.title}`} value={lastLine.counted ?? ''} onChange={(q) => setCounted(lastLine, q)} />
                    </label>
                  </div>
                )}
              </>
            )}
            {!open && <p className={`note note--${note.tone}`} role="status">{note.text}</p>}

            <p className="line__title">{S.countProgress(stocked.filter((l) => l.counted != null).length, stocked.length, units)}</p>
            <div className="toolbar">
              <Segmented label={S.showLabel} value={tab} onChange={(v) => { setTab(v); setPage(0); }}
                options={Object.keys(TABS).map((k) => ({ id: k, name: `${S.stocktakeTabs[k]} (${lines.filter(TABS[k]).length})` }))} />
              <input className="input grow" type="search" aria-label={S.historySearch} placeholder={S.stocktakeSearch} value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
            </div>

            {shown.length === 0
              ? <p className="muted">{S.nothingHere}</p>
              : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">{S.colProduct}</th>
                        <th scope="col">{S.colSku}</th>
                        <th scope="col" className="num">{S.onHand}</th>
                        <th scope="col" className="num">{S.colCounted}</th>
                        <th scope="col" className="num">{S.colDifference}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((l) => (
                        <tr key={l.variant_id}>
                          <td>{l.title}</td>
                          <td>{l.sku}</td>
                          <td className="num">{l.expected ?? S.unknownQty}</td>
                          <td className="num">{open ? <QtyInput label={`${S.colCounted} ${l.title}`} value={l.counted ?? ''} onChange={(q) => setCounted(l, q)} /> : l.counted ?? S.notCounted}</td>
                          <td className="num">{l.counted == null || l.expected == null ? S.unknownQty : <Delta n={l.counted - l.expected} />}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            <Pager page={page} count={shown.length} onPage={setPage} />

            {open && (
              <div className="action-bar">
                <button type="button" className="btn" disabled={loading != null || !lines.length} onClick={startReview}>{S.reviewButton}</button>
              </div>
            )}
          </>
        )}
    </section>
  );
}
