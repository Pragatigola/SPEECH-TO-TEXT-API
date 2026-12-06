import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });

/* ---------------- PostgreSQL ---------------- */
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

await pool.query(`
  CREATE TABLE IF NOT EXISTS transcriptions (
    id         SERIAL PRIMARY KEY,
    content    TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

/* ---------------- REST: CRUD ---------------- */
const app = express();
app.use(cors());
app.use(express.json());

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  });

// Read all
app.get('/api/items', wrap(async (_req, res) => {
  const r = await pool.query('SELECT * FROM transcriptions ORDER BY created_at DESC');
  res.json(r.rows);
}));

// Create
app.post('/api/items', wrap(async (req, res) => {
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'content is required' });
  const r = await pool.query('INSERT INTO transcriptions (content) VALUES ($1) RETURNING *', [content]);
  res.status(201).json(r.rows[0]);
}));

// Update
app.put('/api/items/:id', wrap(async (req, res) => {
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'content is required' });
  const r = await pool.query(
    'UPDATE transcriptions SET content = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
    [content, req.params.id],
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
  res.json(r.rows[0]);
}));

// Delete
app.delete('/api/items/:id', wrap(async (req, res) => {
  await pool.query('DELETE FROM transcriptions WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Serve the built React app (production)
const dist = path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
}

/* ---------------- WebSocket: browser -> Sarvam ---------------- */
// Browser sends raw 16 kHz PCM16 audio; we wrap it for Sarvam and send back
// { text } for every transcribed segment, then { done: true } after "end".
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/transcribe' });

wss.on('connection', (client, req) => {
  const send = (obj) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify(obj));

  const key = process.env.SARVAM_API_KEY;
  if (!key) {
    send({ error: 'SARVAM_API_KEY is not set on the server' });
    return client.close();
  }

  // The page picks the language: hi-IN (Hindi + English mix) or en-IN (English only).
  // Auto-detect is not used: it can return other Indian scripts (e.g. Punjabi for Hindi).
  const asked = new URL(req.url, 'http://localhost').searchParams.get('lang');
  const languageCode = asked === 'en-IN' ? 'en-IN' : 'hi-IN';

  const qs = new URLSearchParams({
    'language-code': languageCode,
    model: 'saaras:v4',
    // codemix: Hindi words in Devanagari, English words stay in English
    mode: languageCode === 'en-IN' ? 'transcribe' : 'codemix',
    sample_rate: '16000',
    input_audio_codec: 'pcm_s16le',
    high_vad_sensitivity: 'true',
  });
  const upstream = new WebSocket(`wss://api.sarvam.ai/speech-to-text/ws?${qs}`, {
    headers: { 'Api-Subscription-Key': key },
  });

  const queue = [];
  let open = false;
  let ending = false;
  let finished = false;
  let timer;

  const audioMsg = (buf) =>
    JSON.stringify({ audio: { data: Buffer.from(buf).toString('base64'), sample_rate: '16000', encoding: 'audio/wav' } });
  const sendUp = (m) => (open ? upstream.send(m) : queue.push(m));

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    send({ done: true });
    try { upstream.close(); } catch { /* ignore */ }
  };

  upstream.on('open', () => {
    open = true;
    queue.splice(0).forEach((m) => upstream.send(m));
  });

  upstream.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'error') return send({ error: msg.data?.message || 'Sarvam error' });
    if (msg.type === 'data' && msg.data?.transcript?.trim()) {
      send({ text: msg.data.transcript.trim() });
      if (ending) { clearTimeout(timer); timer = setTimeout(finish, 800); }
    }
  });

  upstream.on('unexpected-response', (_req, res) => {
    send({ error: res.statusCode === 403 ? 'Sarvam rejected the API key (403)' : `Sarvam HTTP ${res.statusCode}` });
    client.close();
  });
  upstream.on('error', (e) => console.error('Sarvam error:', e.message));
  upstream.on('close', () => { finish(); client.close(); });

  client.on('message', (data, isBinary) => {
    if (isBinary) return sendUp(audioMsg(data));
    if (data.toString() === 'end' && !ending) {
      ending = true;
      // ~1.5 s of silence so Sarvam's voice detection closes the last segment
      for (let i = 0; i < 15; i++) sendUp(audioMsg(Buffer.alloc(3200)));
      timer = setTimeout(finish, 3500);
    }
  });

  client.on('close', () => {
    clearTimeout(timer);
    if (upstream.readyState <= WebSocket.OPEN) upstream.terminate();
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`Running on http://localhost:${PORT}`));
