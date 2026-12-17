import { useEffect, useImperativeHandle, useRef } from 'react';

/** Large always-ready input. Enter submits. Takes focus back without breaking a text selection. `ref` exposes focus(). */
export default function ScanField({ onScan, placeholder, label, ref: handle }) {
  const ref = useRef(null);
  useImperativeHandle(handle, () => ({ focus: () => ref.current?.focus() }), []);

  useEffect(() => {
    ref.current?.focus();
    const lost = () => document.activeElement === document.body;
    // focusing the input drops the selection, so wait while text is selected (copying a SKU)
    const back = () => { if (lost() && !window.getSelection()?.toString()) ref.current?.focus(); };
    const released = () => setTimeout(back, 100);
    // a scan is typed keys: the first one brings focus back and lands in the field
    // a clicked button or link keeps focus too: a scan must not end up pressing it (space still does)
    const typed = (e) => {
      const away = lost() || ['BUTTON', 'A'].includes(document.activeElement?.tagName);
      if (away && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) ref.current?.focus();
    };
    window.addEventListener('focus', back);
    window.addEventListener('pointerup', released);
    window.addEventListener('keydown', typed);
    return () => {
      window.removeEventListener('focus', back);
      window.removeEventListener('pointerup', released);
      window.removeEventListener('keydown', typed);
    };
  }, []);

  const onKeyDown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const value = e.currentTarget.value;
    e.currentTarget.value = '';
    onScan(value);
  };

  return (
    <label className="scan">
      <span className="scan__label">{label}</span>
      <input
        ref={ref}
        className="scan__input"
        type="text"
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        onKeyDown={onKeyDown}
      />
    </label>
  );
}
