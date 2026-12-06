import React, { useEffect, useRef, useState } from 'react';

// Runs on the audio thread: mic audio -> 16 kHz mono PCM16, 100 ms chunks
const WORKLET = `
class P extends AudioWorkletProcessor {
  constructor() {
    super();
    this.r = sampleRate / 16000; this.pos = 0; this.acc = 0; this.cnt = 0;
    this.out = new Int16Array(1600); this.oi = 0;
    this.port.onmessage = (e) => { if (e.data === 'flush') this.emit(); };
  }
  emit() {
    if (!this.oi) return;
    const c = this.out.slice(0, this.oi);
    this.port.postMessage(c.buffer, [c.buffer]);
    this.oi = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.cnt++; this.pos++;
      if (this.pos >= this.r) {
        this.pos -= this.r;
        const v = Math.max(-1, Math.min(1, this.acc / this.cnt));
        this.acc = 0; this.cnt = 0;
        this.out[this.oi++] = v < 0 ? v * 32768 : v * 32767;
        if (this.oi === this.out.length) this.emit();
      }
    }
    return true;
  }
}
registerProcessor('p', P);
`;

const wsUrl = (lang) =>
  (import.meta.env.VITE_API_URL || window.location.origin).replace(/^http/, 'ws') + `/ws/transcribe?lang=${lang}`;
const api = (path, options) =>
  fetch(`${import.meta.env.VITE_API_URL || ''}/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  }).then((r) => r.json());

// Colour each word by script: Devanagari = Hindi (red), Latin = English (blue)
function Coloured({ text }) {
  let lang = 'en';
  return (
    <span>
      {text.split(/(\s+)/).map((w, i) => {
        if (/[ऀ-ॿ]/.test(w)) lang = 'hi';
        else if (/[A-Za-z]/.test(w)) lang = 'en';
        return <span key={i} className={lang}>{w}</span>;
      })}
    </span>
  );
}

export default function App() {
  const [status, setStatus] = useState('idle'); // idle | listening | stopping
  const [lang, setLang] = useState('hi-IN'); // hi-IN = Hindi + English mix, en-IN = English only
  const [live, setLive] = useState('');
  const [error, setError] = useState('');
  const [items, setItems] = useState([]);
  const [editId, setEditId] = useState(null);
  const [editText, setEditText] = useState('');
  const rec = useRef({});

  const load = () => api('/items').then((d) => Array.isArray(d) && setItems(d));
  useEffect(() => { load(); }, []);

  async function start() {
    setError('');
    setLive('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      const ctx = new AudioContext();
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(ctx, 'p');
      const mute = ctx.createGain();
      mute.gain.value = 0;
      ctx.createMediaStreamSource(stream).connect(node);
      node.connect(mute).connect(ctx.destination);

      const ws = new WebSocket(wsUrl(lang));
      ws.binaryType = 'arraybuffer';
      await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('Cannot reach the server')); });

      rec.current = { stream, ctx, node, ws, text: '' };
      node.port.onmessage = (e) => ws.readyState === 1 && ws.send(e.data);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.error) { setError(m.error); cleanup(); setStatus('idle'); }
        if (m.text) { rec.current.text += (rec.current.text ? ' ' : '') + m.text; setLive(rec.current.text); }
        if (m.done) rec.current.finish?.();
      };
      setStatus('listening');
    } catch (e) {
      cleanup();
      setStatus('idle');
      setError(e.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it in the address bar.' : e.message);
    }
  }

  function cleanup() {
    const r = rec.current;
    r.stream?.getTracks().forEach((t) => t.stop());
    try { r.ctx?.close(); } catch { /* ignore */ }
    try { r.ws?.close(); } catch { /* ignore */ }
    rec.current = {};
  }

  function stop() {
    const r = rec.current;
    setStatus('stopping');
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      const text = r.text;
      cleanup();
      setStatus('idle');
      if (text) { await api('/items', { method: 'POST', body: JSON.stringify({ content: text }) }); load(); }
    };
    r.finish = finish;
    r.node.port.postMessage('flush');
    r.stream.getTracks().forEach((t) => t.stop());
    setTimeout(() => r.ws.readyState === 1 && r.ws.send('end'), 150);
    setTimeout(finish, 6000); // safety net
  }

  const saveEdit = async () => {
    await api(`/items/${editId}`, { method: 'PUT', body: JSON.stringify({ content: editText }) });
    setEditId(null);
    load();
  };
  const remove = async (id) => {
    if (window.confirm('Delete this transcription?')) { await api(`/items/${id}`, { method: 'DELETE' }); load(); }
  };

  return (
    <main className="wrap">
      <h1>Speech to Text <small>हिंदी + English</small></h1>
      <p className="sub">Speak Hindi, English or both. Hindi words show in <b className="hi">Devanagari</b>, English in <b className="en">English</b>.</p>

      <label className="lang">
        Language
        <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={status !== 'idle'}>
          <option value="hi-IN">हिंदी + English (mixed)</option>
          <option value="en-IN">English only</option>
        </select>
      </label>

      <button
        className={`mic ${status}`}
        onClick={status === 'idle' ? start : status === 'listening' ? stop : undefined}
        disabled={status === 'stopping'}
      >
        {status === 'idle' && '🎤 Start speaking'}
        {status === 'listening' && '⏹ Stop & save'}
        {status === 'stopping' && 'Finishing…'}
      </button>

      {error && <div className="error">{error}</div>}

      <div className="box">
        {live ? <Coloured text={live} /> : <span className="hint">{status === 'listening' ? 'Listening… text appears after each pause.' : 'Your words will appear here.'}</span>}
      </div>

      <h2>History ({items.length})</h2>
      {items.length === 0 && <p className="hint">Nothing saved yet.</p>}
      {items.map((it) => (
        <div className="item" key={it.id}>
          {editId === it.id ? (
            <>
              <textarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={3} />
              <div className="btns">
                <button onClick={saveEdit}>Save</button>
                <button onClick={() => setEditId(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <p><Coloured text={it.content} /></p>
              <div className="meta">
                <span>{new Date(it.created_at).toLocaleString()}</span>
                <span className="btns">
                  <button onClick={() => { setEditId(it.id); setEditText(it.content); }}>Edit</button>
                  <button className="del" onClick={() => remove(it.id)}>Delete</button>
                </span>
              </div>
            </>
          )}
        </div>
      ))}
    </main>
  );
}
