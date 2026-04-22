import { env } from "@my-better-t-app/env/server";
import { db } from "@my-better-t-app/db";
import { chunks, sessions } from "@my-better-t-app/db/schema/index";
import { AssemblyAI } from "assemblyai";
import { eq, and, isNull } from "drizzle-orm";

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { existsSync, mkdirSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const UPLOADS_DIR = join(process.cwd(), "uploads");

if (!existsSync(UPLOADS_DIR)) {
  mkdirSync(UPLOADS_DIR, { recursive: true });
}

const assemblyai = new AssemblyAI({ apiKey: env.ASSEMBLYAI_API_KEY });

const app = new Hono();

app.use(logger());
app.use(
  "/*",
  cors({
    origin: (origin) => {
      // Allow wildcard or specific origin
      if (env.CORS_ORIGIN === "*") return origin;
      return env.CORS_ORIGIN === origin ? origin : null;
    },
    allowMethods: ["GET", "POST", "OPTIONS"],
  }),
);

app.onError((err, c) => {
  console.error("❌ SERVER ERROR:", err);
  return c.json({ error: "Internal Server Error", message: err.message }, 500);
});

app.get("/", (c) => {
  return c.text("OK");
});

// ─── Session ──────────────────────────────────────────────────────────────────

app.post("/api/sessions", async (c) => {
  const sessionId = crypto.randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    status: "recording",
  });

  const sessionDir = join(UPLOADS_DIR, sessionId);
  mkdirSync(sessionDir, { recursive: true });

  return c.json({ sessionId });
});

// ─── Chunk Upload ──────────────────────────────────────────────────────────────

app.post("/api/chunks/upload", async (c) => {
  const formData = await c.req.formData();
  const file = formData.get("audio") as File | null;
  const sessionId = formData.get("sessionId") as string | null;
  const chunkIndexRaw = formData.get("chunkIndex") as string | null;
  const chunkId = formData.get("chunkId") as string | null;

  if (!file || !sessionId || chunkIndexRaw === null || !chunkId) {
    return c.json({ error: "Missing required fields" }, 400);
  }

  const chunkIndex = Number.parseInt(chunkIndexRaw, 10);
  if (Number.isNaN(chunkIndex)) {
    return c.json({ error: "Invalid chunkIndex" }, 400);
  }

  const sessionDir = join(UPLOADS_DIR, sessionId);
  if (!existsSync(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true });
  }

  const fileName = `chunk-${String(chunkIndex).padStart(4, "0")}.wav`;
  const filePath = join(sessionDir, fileName);

  const arrayBuffer = await file.arrayBuffer();
  await writeFile(filePath, Buffer.from(arrayBuffer));

  // Upsert chunk record (in case of re-upload from OPFS recovery)
  const existing = await db
    .select()
    .from(chunks)
    .where(and(eq(chunks.sessionId, sessionId), eq(chunks.chunkIndex, chunkIndex)))
    .limit(1);

  if (existing.length > 0 && existing[0] !== undefined) {
    await db
      .update(chunks)
      .set({ filePath, ackedAt: new Date() })
      .where(eq(chunks.id, existing[0].id));
  } else {
    await db.insert(chunks).values({
      id: chunkId,
      sessionId,
      chunkIndex,
      filePath,
      ackedAt: new Date(),
    });
  }

  return c.json({ ok: true, chunkId, filePath });
});

// ─── Reconcile ──────────────────────────────────────────────────────────────────

app.get("/api/chunks/reconcile", async (c) => {
  const sessionId = c.req.query("sessionId");
  if (!sessionId) return c.json({ error: "sessionId required" }, 400);

  const dbChunks = await db
    .select()
    .from(chunks)
    .where(eq(chunks.sessionId, sessionId));

  const missingChunkIndices: number[] = [];
  for (const chunk of dbChunks) {
    if (!existsSync(chunk.filePath)) {
      missingChunkIndices.push(chunk.chunkIndex);
    }
  }

  // Also find DB acks without a file match
  const unackedChunks = await db
    .select()
    .from(chunks)
    .where(and(eq(chunks.sessionId, sessionId), isNull(chunks.ackedAt)));

  return c.json({
    missingChunkIndices,
    unackedCount: unackedChunks.length,
    totalChunks: dbChunks.length,
  });
});

// ─── Transcribe ──────────────────────────────────────────────────────────────────

app.post("/api/sessions/:id/transcribe", async (c) => {
  const sessionId = c.req.param("id");

  const session = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (session.length === 0) return c.json({ error: "Session not found" }, 404);

  // Mark session as processing
  await db
    .update(sessions)
    .set({ status: "processing" })
    .where(eq(sessions.id, sessionId));

  const sessionDir = join(UPLOADS_DIR, sessionId);
  if (!existsSync(sessionDir)) {
    await db
      .update(sessions)
      .set({ status: "error" })
      .where(eq(sessions.id, sessionId));
    return c.json({ error: "No chunks found" }, 404);
  }

  const files = (await readdir(sessionDir))
    .filter((f) => f.endsWith(".wav"))
    .sort();

  if (files.length === 0) {
    await db
      .update(sessions)
      .set({ status: "error" })
      .where(eq(sessions.id, sessionId));
    return c.json({ error: "No WAV chunks found" }, 404);
  }

  // Merge all WAV chunks into one buffer
  const mergedAudio = await mergeWavFiles(
    files.map((f) => join(sessionDir, f)),
  );

  // Upload merged audio to AssemblyAI
  const uploadUrl = await assemblyai.files.upload(mergedAudio);

  const transcript = await assemblyai.transcripts.submit({
    audio_url: uploadUrl,
    language_code: "en",
    speech_models: ["universal-3-pro", "universal-2"],
    speaker_labels: true,
    speakers_expected: 5,
  });

  if (transcript.status === "error") {
    await db
      .update(sessions)
      .set({ status: "error" })
      .where(eq(sessions.id, sessionId));
    return c.json({ error: transcript.error ?? "Transcription failed" }, 500);
  }

  await db
    .update(sessions)
    .set({
      status: "processing",
      transcriptId: transcript.id,
    })
    .where(eq(sessions.id, sessionId));

  return c.json({ ok: true, transcriptId: transcript.id });
});

// ─── Get Transcript ────────────────────────────────────────────────────────────

app.get("/api/sessions/:id/transcript", async (c) => {
  const sessionId = c.req.param("id");

  const session = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (session.length === 0) return c.json({ error: "Session not found" }, 404);

  const s = session[0];
  if (!s) return c.json({ error: "Session not found" }, 404);

  if (s.status === "recording") {
    return c.json({ status: "recording", utterances: null });
  }

  if (s.status === "processing" && s.transcriptId) {
    // Poll AssemblyAI for updates
    const transcript = await assemblyai.transcripts.get(s.transcriptId);
    
    if (transcript.status === "completed") {
      await db
        .update(sessions)
        .set({
          status: "done",
          transcriptJson: JSON.stringify(transcript.utterances ?? []),
        })
        .where(eq(sessions.id, sessionId));
        
      return c.json({ status: "done", utterances: transcript.utterances ?? [] });
    } else if (transcript.status === "error") {
      await db
        .update(sessions)
        .set({ status: "error" })
        .where(eq(sessions.id, sessionId));
        
      return c.json({ status: "error", utterances: null });
    } else {
      // Still queued/processing
      return c.json({ status: "processing", utterances: null });
    }
  }

  if (s.status === "processing") {
     return c.json({ status: "processing", utterances: null });
  }

  if (s.status === "error") {
    return c.json({ status: "error", utterances: null });
  }

  const utterances = s.transcriptJson
    ? (JSON.parse(s.transcriptJson) as TranscriptUtterance[])
    : [];

  return c.json({ status: s.status, utterances });
});

// ─── WAV Merge Utility ─────────────────────────────────────────────────────────

interface TranscriptUtterance {
  speaker: string;
  text: string;
  start: number;
  end: number;
}

async function mergeWavFiles(filePaths: string[]): Promise<Buffer> {
  if (filePaths.length === 0) return Buffer.alloc(0);

  const audioDataBuffers: Buffer[] = [];
  let sampleRate = 16000;
  let numChannels = 1;
  let bitsPerSample = 16;

  for (const filePath of filePaths) {
    const data = await readFile(filePath);
    // WAV header is 44 bytes; skip it for all but the first
    const headerSize = 44;
    if (data.length > headerSize) {
      // Parse sample rate from first file header
      if (audioDataBuffers.length === 0) {
        sampleRate = data.readUInt32LE(24);
        numChannels = data.readUInt16LE(22);
        bitsPerSample = data.readUInt16LE(34);
      }
      audioDataBuffers.push(data.subarray(headerSize));
    }
  }

  const audioData = Buffer.concat(audioDataBuffers);
  const header = buildWavHeader(audioData.length, sampleRate, numChannels, bitsPerSample);

  return Buffer.concat([header, audioData]);
}

function buildWavHeader(
  dataLength: number,
  sampleRate: number,
  numChannels: number,
  bitsPerSample: number,
): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataLength, 40);

  return header;
}

export default app;
