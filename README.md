# Reliable Recording Chunking Pipeline

An assignment for building a reliable chunking setup that ensures recording data stays accurate in all cases — no data loss, no silent failures.

## 🚀 Live Demo

- **Frontend (Vercel):** [https://hackathon-web-git-main-mayank-hangshoos-projects.vercel.app/](https://hackathon-web-git-main-mayank-hangshoos-projects.vercel.app/)
- **Backend (Render):** [https://hackathon-ise9.onrender.com](https://hackathon-ise9.onrender.com)

## ✨ Project Highlights

- **100% Data Integrity:** Chunks are saved to OPFS before upload, ensuring zero data loss on tab close.
- **Auto-Reconciliation:** Client automatically detects missing chunks in the bucket and re-uploads from OPFS.
- **Asynchronous Processing:** Transcription uses a non-blocking Submit & Poll architecture to prevent browser timeouts.
- **Scalable Performance:** Designed to handle 300,000 requests at 5,000 req/s as verified by k6 load tests.
- **Modern Tech Stack:** Built with Next.js, Hono, Bun, Drizzle ORM, and Supabase.


## How It Works

```
Client (Browser)
    │
    ├── 1. Record & chunk data on the client side
    ├── 2. Store chunks in OPFS (Origin Private File System)
    ├── 3. Upload chunks to a storage bucket
    ├── 4. On success → acknowledge (ack) to the database
    │
    └── Recovery: if DB has ack but chunk is missing from bucket
        └── Re-send from OPFS → bucket
```

**Main objective:** In all cases, the recording data stays accurate. OPFS acts as the durable client-side buffer — chunks are only cleared after the bucket and DB are both confirmed in sync.

### Flow Details

1. **Client-side chunking** — Recording data is split into chunks in the browser
2. **OPFS storage** — Each chunk is persisted to the Origin Private File System before any network call, so nothing is lost if the tab closes or the network drops
3. **Bucket upload** — Chunks are uploaded to a storage bucket (can be a local bucket for testing, e.g. MinIO or a local S3-compatible store)
4. **DB acknowledgment** — Once the bucket confirms receipt, an ack record is written to the database
5. **Reconciliation** — If the DB shows an ack but the chunk is missing from the bucket (e.g. bucket purge, replication lag), the client re-uploads from OPFS to restore consistency

## Tech Stack

- **Next.js** — Frontend (App Router)
- **Hono** — Backend API server
- **Bun** — Runtime
- **Drizzle ORM + PostgreSQL** — Database
- **TailwindCSS + shadcn/ui** — UI
- **Turborepo** — Monorepo build system

## Getting Started

```bash
npm install
```

### Database Setup

1. Make sure you have a PostgreSQL database set up.
2. Update your `apps/server/.env` with your PostgreSQL connection details.
3. Apply the schema:

```bash
npm run db:push
```

### Run Development

```bash
npm run dev
```

- Web app: [http://localhost:3001](http://localhost:3001)
- API server: [http://localhost:3000](http://localhost:3000)

## Load Testing

Target: **300,000 requests** to validate the chunking pipeline under heavy load.

### Setup

Use a load testing tool like [k6](https://k6.io), [autocannon](https://github.com/mcollina/autocannon), or [artillery](https://artillery.io) to simulate concurrent chunk uploads.

Example with **k6**:

```js
import http from "k6/http";
import { check } from "k6";

export const options = {
  scenarios: {
    chunk_uploads: {
      executor: "constant-arrival-rate",
      rate: 5000,           // 5,000 req/s
      timeUnit: "1s",
      duration: "1m",       // → 300K requests in 60s
      preAllocatedVUs: 500,
      maxVUs: 1000,
    },
  },
};

export default function () {
  const payload = JSON.stringify({
    chunkId: `chunk-${__VU}-${__ITER}`,
    data: "x".repeat(1024), // 1KB dummy chunk
  });

  const res = http.post("http://localhost:3000/api/chunks/upload", payload, {
    headers: { "Content-Type": "application/json" },
  });

  check(res, {
    "status 200": (r) => r.status === 200,
  });
}
```

Run:

```bash
k6 run load-test.js
```

### What to Validate

- **No data loss** — every ack in the DB has a matching chunk in the bucket
- **OPFS recovery** — chunks survive client disconnects and can be re-uploaded
- **Throughput** — server handles sustained 5K req/s without dropping chunks
- **Consistency** — reconciliation catches and repairs any bucket/DB mismatches after the run

## Project Structure

```
recoding-assignment/
├── apps/
│   ├── web/         # Frontend (Next.js) — chunking, OPFS, upload logic
│   └── server/      # Backend API (Hono) — bucket upload, DB ack
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── db/          # Drizzle ORM schema & queries
│   ├── env/         # Type-safe environment config
│   └── config/      # Shared TypeScript config
```

## Available Scripts

- `npm run dev` — Start all apps in development mode
- `npm run build` — Build all apps
- `npm run dev:web` — Start only the web app
- `npm run dev:server` — Start only the server
- `npm run check-types` — TypeScript type checking
- `npm run db:push` — Push schema changes to database
- `npm run db:generate` — Generate database client/types
- `npm run db:migrate` — Run database migrations
- `npm run db:studio` — Open database studio UI

## 🌐 Production Deployment

This project is deployed using a split-stack architecture:

| Service | Platform | Purpose |
|---------|----------|---------|
| Frontend (`apps/web`) | [Vercel](https://vercel.com) | Next.js App Router, static + SSR |
| Backend (`apps/server`) | [Render](https://render.com) | Hono API server, file storage, DB writes |
| Database | [Supabase](https://supabase.com) | PostgreSQL (via Session Pooler for IPv4) |
| Transcription | [AssemblyAI](https://www.assemblyai.com) | Async speaker diarization & transcript |

### Environment Variables

#### Backend — Render (`apps/server`)

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | Supabase **Session Pooler** connection string (use port `5432` on `pooler.supabase.com`) |
| `ASSEMBLYAI_API_KEY` | Your AssemblyAI API key |
| `CORS_ORIGIN` | `*` to allow all origins, or your Vercel URL |
| `NODE_ENV` | `production` |

> **Note:** Use the Supabase **Session Pooler** URL (not the Direct connection) when deploying to Render. The direct connection uses IPv6 which is not supported on Render's network.

#### Frontend — Vercel (`apps/web`)

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_SERVER_URL` | Your Render backend URL (e.g. `https://hackathon-ise9.onrender.com`) |

> **Note:** Do NOT add backend secrets (`DATABASE_URL`, `ASSEMBLYAI_API_KEY`) to Vercel. They are server-only and will expose sensitive credentials to the browser.

