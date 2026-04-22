"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const SAMPLE_RATE = 16000;
const BUFFER_SIZE = 4096;
const API_BASE = process.env.NEXT_PUBLIC_SERVER_URL ?? "http://localhost:3000";

export interface WavChunk {
  id: string;
  blob: Blob;
  url: string;
  duration: number;
  timestamp: number;
  chunkIndex: number;
  uploadStatus: "buffered" | "uploading" | "acked" | "error";
}

export type RecorderStatus = "idle" | "requesting" | "recording" | "paused";

interface UseRecorderOptions {
  chunkDuration?: number;
  deviceId?: string;
  sessionId?: string;
  onSessionCreated?: (id: string) => void;
}

function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);

  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const length = Math.round(input.length / ratio);
  const output = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(low + 1, input.length - 1);
    const frac = srcIndex - low;
    output[i] = input[low] * (1 - frac) + input[high] * frac;
  }
  return output;
}

// ─── OPFS helpers ──────────────────────────────────────────────────────────────

async function opfsWrite(sessionId: string, chunkIndex: number, blob: Blob): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const sessionDir = await root.getDirectoryHandle(sessionId, { create: true });
    const fileName = `chunk-${String(chunkIndex).padStart(4, "0")}.wav`;
    const fileHandle = await sessionDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
  } catch {
    // OPFS write failure is non-fatal — we still attempt upload
  }
}

async function opfsRead(sessionId: string, chunkIndex: number): Promise<Blob | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const sessionDir = await root.getDirectoryHandle(sessionId);
    const fileName = `chunk-${String(chunkIndex).padStart(4, "0")}.wav`;
    const fileHandle = await sessionDir.getFileHandle(fileName);
    return await fileHandle.getFile();
  } catch {
    return null;
  }
}

async function opfsList(sessionId: string): Promise<number[]> {
  const indices: number[] = [];
  try {
    const root = await navigator.storage.getDirectory();
    const sessionDir = await root.getDirectoryHandle(sessionId);
    const dirIterable = sessionDir as unknown as AsyncIterable<[string, FileSystemHandle]>;
    for await (const [name] of dirIterable) {
      const match = /^chunk-(\d+)\.wav$/.exec(name);
      if (match) indices.push(Number.parseInt(match[1], 10));
    }
  } catch {
    // no OPFS data yet
  }
  return indices.sort((a, b) => a - b);
}

async function opfsDelete(sessionId: string, chunkIndex: number): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const sessionDir = await root.getDirectoryHandle(sessionId);
    const fileName = `chunk-${String(chunkIndex).padStart(4, "0")}.wav`;
    await sessionDir.removeEntry(fileName);
  } catch {
    // ignore missing
  }
}

// ─── Upload helpers ─────────────────────────────────────────────────────────────

async function uploadChunk(
  blob: Blob,
  sessionId: string,
  chunkId: string,
  chunkIndex: number,
  retries = 3,
): Promise<boolean> {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const form = new FormData();
      form.append("audio", blob, `chunk-${chunkIndex}.wav`);
      form.append("sessionId", sessionId);
      form.append("chunkId", chunkId);
      form.append("chunkIndex", String(chunkIndex));

      const res = await fetch(`${API_BASE}/api/chunks/upload`, {
        method: "POST",
        body: form,
      });

      if (res.ok) return true;
    } catch {
      // retry
      if (attempt < retries - 1) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  }
  return false;
}

// ─── Hook ──────────────────────────────────────────────────────────────────────

export function useRecorder(options: UseRecorderOptions = {}) {
  const { chunkDuration = 5, deviceId } = options;

  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [chunks, setChunks] = useState<WavChunk[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [opfsChunkCount, setOpfsChunkCount] = useState(0);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const samplesRef = useRef<Float32Array[]>([]);
  const sampleCountRef = useRef(0);
  const chunkThreshold = SAMPLE_RATE * chunkDuration;
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef(0);
  const pausedElapsedRef = useRef(0);
  const statusRef = useRef<RecorderStatus>("idle");
  const chunkIndexRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);

  statusRef.current = status;
  sessionIdRef.current = sessionId;

  const processAndUploadChunk = useCallback(
    async (samplesArrays: Float32Array[], sid: string, chunkIndex: number) => {
      const totalLen = samplesArrays.reduce((n, b) => n + b.length, 0);
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const buf of samplesArrays) {
        merged.set(buf, offset);
        offset += buf.length;
      }

      const blob = encodeWav(merged, SAMPLE_RATE);
      const url = URL.createObjectURL(blob);
      const chunkId = crypto.randomUUID();

      const chunk: WavChunk = {
        id: chunkId,
        blob,
        url,
        duration: merged.length / SAMPLE_RATE,
        timestamp: Date.now(),
        chunkIndex,
        uploadStatus: "buffered",
      };

      setChunks((prev) => [...prev, chunk]);

      // 1. Persist to OPFS first (durable buffer)
      await opfsWrite(sid, chunkIndex, blob);
      setOpfsChunkCount((n) => n + 1);

      // 2. Upload to server
      setChunks((prev) =>
        prev.map((c) => (c.id === chunkId ? { ...c, uploadStatus: "uploading" } : c)),
      );

      const success = await uploadChunk(blob, sid, chunkId, chunkIndex);

      setChunks((prev) =>
        prev.map((c) =>
          c.id === chunkId ? { ...c, uploadStatus: success ? "acked" : "error" } : c,
        ),
      );

      if (success) {
        // Clear from OPFS only after confirmed bucket+DB sync
        await opfsDelete(sid, chunkIndex);
        setOpfsChunkCount((n) => Math.max(0, n - 1));
      } else {
        // OPFS will be used for recovery on next reconcile
      }
    },
    [],
  );

  const flushChunk = useCallback(() => {
    const sid = sessionIdRef.current;
    if (samplesRef.current.length === 0 || !sid) return;

    const samplesToFlush = [...samplesRef.current];
    const index = chunkIndexRef.current;
    samplesRef.current = [];
    sampleCountRef.current = 0;
    chunkIndexRef.current += 1;

    processAndUploadChunk(samplesToFlush, sid, index);
  }, [processAndUploadChunk]);

  // Exact Hackathon Requirement: "If the DB shows an ack but the chunk is missing from the bucket... the client re-uploads from OPFS"
  const reconcileOpfs = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;

    try {
      const res = await fetch(`${API_BASE}/api/chunks/reconcile?sessionId=${sid}`);
      const data = await res.json() as { missingChunkIndices?: number[] };
      
      if (data.missingChunkIndices && data.missingChunkIndices.length > 0) {
        for (const idx of data.missingChunkIndices) {
          const blob = await opfsRead(sid, idx);
          if (!blob) continue;
          
          setChunks((prev) =>
            prev.map((c) =>
              c.chunkIndex === idx ? { ...c, uploadStatus: "uploading" } : c,
            ),
          );

          const chunkId = crypto.randomUUID();
          const success = await uploadChunk(blob, sid, chunkId, idx);

          setChunks((prev) =>
            prev.map((c) =>
              c.chunkIndex === idx ? { ...c, uploadStatus: success ? "acked" : "error" } : c,
            ),
          );

          if (success) {
            await opfsDelete(sid, idx);
            setOpfsChunkCount((n) => Math.max(0, n - 1));
          }
        }
      }
    } catch {
      // Reconcile failed, can retry later
    }
  }, []);

  const start = useCallback(async () => {
    if (statusRef.current === "recording") return;

    setStatus("requesting");
    try {
      // Create server session
      const res = await fetch(`${API_BASE}/api/sessions`, { method: "POST" });
      const { sessionId: sid } = (await res.json()) as { sessionId: string };
      setSessionId(sid);
      sessionIdRef.current = sid;
      chunkIndexRef.current = 0;

      // Run OPFS reconciliation for this session
      reconcileOpfs();

      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId
          ? { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true }
          : { echoCancellation: true, noiseSuppression: true },
      });

      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(mediaStream);
      const processor = audioCtx.createScriptProcessor(BUFFER_SIZE, 1, 1);
      const nativeSampleRate = audioCtx.sampleRate;

      processor.onaudioprocess = (e) => {
        if (statusRef.current !== "recording") return;

        const input = e.inputBuffer.getChannelData(0);
        const resampled = resample(new Float32Array(input), nativeSampleRate, SAMPLE_RATE);

        samplesRef.current.push(resampled);
        sampleCountRef.current += resampled.length;

        if (sampleCountRef.current >= chunkThreshold) {
          const samplesToFlush = [...samplesRef.current];
          const index = chunkIndexRef.current;
          samplesRef.current = [];
          sampleCountRef.current = 0;
          chunkIndexRef.current += 1;

          const currentSid = sessionIdRef.current;
          if (currentSid) {
            processAndUploadChunk(samplesToFlush, currentSid, index);
          }
        }
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);

      streamRef.current = mediaStream;
      audioCtxRef.current = audioCtx;
      processorRef.current = processor;
      setStream(mediaStream);

      samplesRef.current = [];
      sampleCountRef.current = 0;
      pausedElapsedRef.current = 0;
      startTimeRef.current = Date.now();
      setElapsed(0);
      setChunks([]);
      setOpfsChunkCount(0);
      setStatus("recording");

      timerRef.current = setInterval(() => {
        if (statusRef.current === "recording") {
          setElapsed(
            pausedElapsedRef.current + (Date.now() - startTimeRef.current) / 1000,
          );
        }
      }, 100);
    } catch {
      setStatus("idle");
    }
  }, [deviceId, chunkThreshold, processAndUploadChunk, reconcileOpfs]);

  const stop = useCallback(() => {
    flushChunk();

    processorRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    if (audioCtxRef.current?.state !== "closed") {
      audioCtxRef.current?.close();
    }
    if (timerRef.current) clearInterval(timerRef.current);

    processorRef.current = null;
    audioCtxRef.current = null;
    streamRef.current = null;
    setStream(null);
    setStatus("idle");
  }, [flushChunk]);

  const pause = useCallback(() => {
    if (statusRef.current !== "recording") return;
    pausedElapsedRef.current += (Date.now() - startTimeRef.current) / 1000;
    setStatus("paused");
  }, []);

  const resume = useCallback(() => {
    if (statusRef.current !== "paused") return;
    startTimeRef.current = Date.now();
    setStatus("recording");
  }, []);

  const clearChunks = useCallback(() => {
    for (const c of chunks) URL.revokeObjectURL(c.url);
    setChunks([]);
  }, [chunks]);

  useEffect(() => {
    return () => {
      processorRef.current?.disconnect();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (audioCtxRef.current?.state !== "closed") {
        audioCtxRef.current?.close();
      }
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  return {
    status,
    start,
    stop,
    pause,
    resume,
    chunks,
    elapsed,
    stream,
    clearChunks,
    sessionId,
    opfsChunkCount,
    reconcileOpfs,
  };
}
