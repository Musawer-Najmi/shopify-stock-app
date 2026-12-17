import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import JsBarcode from 'jsbarcode';
import { S } from '../strings.js';
import { DEFAULTS, PRESETS, TEXT_SIZES, money } from '../labelLogic.js';
import { Segmented } from './common.jsx';

const KEY = 'ea-stock-label-size';
const load = () => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.w > 0 && s?.h > 0) return { ...DEFAULTS, ...s };
  } catch { /* storage blocked or empty */ }
  return DEFAULTS;
};

/** Product labels (with a variantId) follow the design; bin labels stay code only. */
function Label({ variantId, code, title, sub, price, compareAtPrice, currency, design: d }) {
  const ref = useRef(null);
  const product = Boolean(variantId);
  useEffect(() => {
    try {
      // Code 128 reads back as the same text for the existing 14-digit codes, new EAN codes and bin names.
      // The side margins are the quiet zone; the bars then stretch to fill the label.
      JsBarcode(ref.current, code, { format: 'CODE128', margin: 0, marginLeft: 20, marginRight: 20, height: 40, displayValue: false });
      ref.current.setAttribute('preserveAspectRatio', 'none');
    } catch { /* characters Code 128 cannot hold: the printed number is still there */ }
  }, [code]);
  const old = product && d.price && d.compare && Number(compareAtPrice) > Number(price);
  return (
    <div className={`label${d.oneLine ? ' label--one-line' : ''}`}>
      {product && d.logo && <img className="label__logo" src={d.logo} alt="" />}
      {product && d.header && <span className="label__text">{d.header}</span>}
      {title && (!product || d.name) && <span className="label__title">{title}</span>}
      <svg ref={ref} className="label__code" />
      {(!product || d.number) && <span className="label__number">{code}</span>}
      {sub && (!product || d.sku) && <span className="label__text">{sub}</span>}
      {product && d.price && price != null && (
        <span className="label__price">{old && <s>{money(compareAtPrice, currency)}</s>}{money(price, currency)}</span>
      )}
      {product && d.footer && <span className="label__text">{d.footer}</span>}
    </div>
  );
}

const vars = (d) => ({ '--label-w': `${d.w}mm`, '--label-h': `${d.h}mm`, '--label-font': TEXT_SIZES[d.text] });
const FIELDS = ['name', 'sku', 'price', 'compare', 'number', 'oneLine'];

function Designer({ design, change }) {
  const [error, setError] = useState('');
  const upload = (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/') || file.size > 200_000) { setError(S.logoTooBig); return; }
    setError('');
    const reader = new FileReader();
    reader.onload = () => change({ logo: reader.result });
    reader.readAsDataURL(file);
  };

  return (
    <div className="card">
      <p className="line__title">{S.designTitle}</p>
      <div className="toolbar">
        <Segmented label={S.labelSize} value={`${design.w}x${design.h}`} onChange={(v) => { const [w, h] = v.split('x').map(Number); change({ w, h }); }}
          options={PRESETS.map(([w, h]) => ({ id: `${w}x${h}`, name: `${w} × ${h} mm` }))} />
        <Segmented label={S.textSize} value={design.text} onChange={(text) => change({ text })}
          options={Object.keys(TEXT_SIZES).map((id) => ({ id, name: S.textSizes[id] }))} />
      </div>
      <div className="checks">
        {FIELDS.map((k) => (
          <label key={k}>
            <input type="checkbox" className="check" checked={design[k]} disabled={k === 'compare' && !design.price} onChange={(e) => change({ [k]: e.target.checked })} />
            {S.labelFields[k]}
          </label>
        ))}
      </div>
      <div className="form-row">
        {['header', 'footer'].map((k) => (
          <label key={k} className="field grow">
            <span className="field__label">{S.labelFields[k]}</span>
            <input className="input" maxLength={40} value={design[k]} onChange={(e) => change({ [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <div className="toolbar">
        <label className="field">
          <span className="field__label">{S.logo}</span>
          <input type="file" accept="image/*" onChange={upload} />
        </label>
        {design.logo && <button type="button" className="link" onClick={() => change({ logo: '' })}>{S.removeLogo}</button>}
      </div>
      <p className="note note--error" role="status">{error}</p>
    </div>
  );
}

/**
 * Label size plus a button that prints `labels` [{code, title, sub, copies, variantId?, price?}] through the browser.
 * `designer` adds the look controls and a preview.
 */
export default function PrintLabels({ labels, designer, disabled }) {
  // shortcut: saved in this browser only; store it in D1 if several devices must share one design
  const [design, setDesign] = useState(load);
  const all = labels.flatMap((l) => Array.from({ length: Math.min(Number(l.copies) || 0, 200) }, (_, i) => ({ ...l, key: `${l.variantId || l.code}-${i}` })));

  const change = (patch) => setDesign((d) => {
    const next = { ...d, ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });

  return (
    <>
      {designer && <Designer design={design} change={change} />}
      {designer && labels.length > 0 && (
        <div className="preview" style={vars(design)}>
          <p className="muted">{S.previewHint}</p>
          <Label {...labels[0]} design={design} />
        </div>
      )}
      <div className="print-bar">
        {['w', 'h'].map((k) => (
          <label key={k} className="field">
            <span className="field__label">{k === 'w' ? S.labelWidth : S.labelHeight}</span>
            <input className="input qty" type="number" min={k === 'w' ? 20 : 10} value={design[k]} onChange={(e) => change({ [k]: Number(e.target.value) })} />
          </label>
        ))}
        <button type="button" className="btn" disabled={disabled || !all.length} onClick={() => window.print()}>{S.printLabels(all.length)}</button>
      </div>
      {createPortal(
        <div className="print-area" style={vars(design)}>
          <style>{`@page { size: ${design.w}mm ${design.h}mm; margin: 0; }`}</style>
          {all.map(({ key, ...l }) => <Label key={key} {...l} design={design} />)}
        </div>,
        document.body,
      )}
    </>
  );
}
