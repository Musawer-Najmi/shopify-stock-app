import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson, postJson } from './api.js';
import { S, errorText } from './strings.js';
import { attempt } from './packLogic.js';
import { beepError, beepOk } from './sound.js';

/** GET that reloads when the url changes. url null = nothing to load. */
export function useLoad(url) {
  const [state, setState] = useState({ data: null, error: null });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    if (!url) return;
    try {
      const data = await getJson(url);
      if (n === seq.current) setState({ data, error: null });
    } catch (e) {
      if (n === seq.current) setState({ data: null, error: e });
    }
  }, [url]);
  useEffect(() => { setState({ data: null, error: null }); reload(); }, [reload]);
  return { ...state, reload };
}

/**
 * One save at a time. An unconfirmed save keeps its actionId, body and onDone, so calling save()
 * again repeats exactly the same request (stock is never changed twice) and still finishes the screen.
 */
export function useSave() {
  const [phase, setPhase] = useState('idle'); // idle | saving | retry
  const [msg, setMsg] = useState({ text: '', tone: '' });
  const pending = useRef(null);
  const running = useRef(false);

  const say = (text, tone = 'error') => setMsg({ text, tone });

  const save = async (path, body, onDone) => {
    if (running.current) return;
    running.current = true;
    const req = pending.current ?? { path, onDone, body: { ...body, actionId: crypto.randomUUID() } };
    pending.current = req;
    setPhase('saving');
    say('', '');
    const o = await attempt(() => postJson(req.path, req.body));
    running.current = false;
    if (!o.keep) pending.current = null;
    if (o.kind === 'done') { beepOk(); setPhase('idle'); req.onDone?.(o.res ?? {}); return; }
    beepError();
    if (o.keep) { setPhase('retry'); say(o.kind === 'unauthorized' ? S.unauthorizedTitle : S.saveUnsure); }
    else { setPhase('idle'); say(errorText(o.err)); }
  };

  return { save, say, msg, phase, busy: phase !== 'idle' };
}
