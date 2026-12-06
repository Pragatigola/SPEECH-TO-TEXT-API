# Simple Speech-to-Text (PERN + Sarvam)

One-page app: speak Hindi, English, or both. Hindi words show in Devanagari, English in English.
Transcriptions are saved in PostgreSQL with create / read / edit / delete.

Files that matter:
- `backend/server.js` — Express API + PostgreSQL + Sarvam WebSocket bridge (one file)
- `frontend/src/App.jsx` — the whole page (one file)

## Run locally (Windows PowerShell)

1. Install Node.js (LTS) and PostgreSQL. Get a Sarvam API key at https://dashboard.sarvam.ai
2. Create the database:
   ```powershell
   cd "C:\Program Files\PostgreSQL\16\bin"
   .\psql.exe -U postgres -c "CREATE DATABASE bolo;"
   ```
   (change `16` to your PostgreSQL version)
3. Configure the backend:
   ```powershell
   cd $HOME\Desktop\bolo-simple\backend
   copy .env.example .env
   notepad .env
   ```
   Set `DATABASE_URL` (your PostgreSQL password) and `SARVAM_API_KEY`, then save.
4. Terminal 1 — backend:
   ```powershell
   cd $HOME\Desktop\bolo-simple\backend
   npm install
   npm run dev
   ```
5. Terminal 2 — frontend:
   ```powershell
   cd $HOME\Desktop\bolo-simple\frontend
   npm install
   npm run dev
   ```
6. Open http://localhost:5173 in Chrome or Edge, allow the microphone, and click **Start speaking**.

## Deploy on Render (one service)

- Create a Render PostgreSQL, then a Web Service from your GitHub repo.
- Build command: `npm run build` — Start command: `npm start`
- Env vars: `DATABASE_URL`, `PGSSL=true`, `SARVAM_API_KEY`

## Notes

- Sarvam transcribes per spoken segment, so text appears after each short pause.
- After you click Stop there is a short wait while the last segment finishes, then it is saved.
- Pick the language on the page before you start: "हिंदी + English (mixed)" (`hi-IN`, `codemix`) keeps Hindi in Devanagari and English words in English. "English only" (`en-IN`) is best for fully English sentences.
- Auto-detect is not used: it can return other Indian scripts such as Punjabi.
=======
# SPEECH-TO-TEXT-API
>>>>>>> af93974c85aeb1e5e9ea926cd886508e800f58f9
