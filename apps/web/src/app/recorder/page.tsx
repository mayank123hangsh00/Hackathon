"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CloudUpload,
  HardDriveDownload,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";

import { Button } from "@my-better-t-app/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@my-better-t-app/ui/components/card";
import { LiveWaveform } from "@/components/ui/live-waveform";
import { useRecorder, type WavChunk } from "@/hooks/use-recorder";

const API_BASE = process.env.NEXT_PUBLIC_SERVER_URL ?? "http://localhost:3000";

// ─── Speaker color palette ─────────────────────────────────────────────────────

const SPEAKER_COLORS = [
  { bg: "bg-violet-500/20", border: "border-violet-500/40", text: "text-violet-300", dot: "bg-violet-400" },
  { bg: "bg-sky-500/20", border: "border-sky-500/40", text: "text-sky-300", dot: "bg-sky-400" },
  { bg: "bg-emerald-500/20", border: "border-emerald-500/40", text: "text-emerald-300", dot: "bg-emerald-400" },
  { bg: "bg-amber-500/20", border: "border-amber-500/40", text: "text-amber-300", dot: "bg-amber-400" },
  { bg: "bg-rose-500/20", border: "border-rose-500/40", text: "text-rose-300", dot: "bg-rose-400" },
];

// ─── Types ──────────────────────────────────────────────────────────────────────

interface Utterance {
  speaker: string;
  text: string;
  start: number;
  end: number;
}

type TranscriptStatus = "idle" | "processing" | "done" | "error";

// ─── Helpers ───────────────────────────────────────────────────────────────────

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${ms}`;
}

function formatMs(ms: number) {
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${(s % 60).toFixed(0)}s`;
}

function speakerLabel(speaker: string, speakerMap: Map<string, number>): string {
  if (!speakerMap.has(speaker)) {
    speakerMap.set(speaker, speakerMap.size + 1);
  }
  return `Person ${speakerMap.get(speaker)}`;
}

function speakerColor(speaker: string, speakerMap: Map<string, number>) {
  const idx = (speakerMap.get(speaker) ?? 1) - 1;
  return SPEAKER_COLORS[idx % SPEAKER_COLORS.length];
}

// ─── Chunk Row ─────────────────────────────────────────────────────────────────

function ChunkRow({ chunk, index }: { chunk: WavChunk; index: number }) {
  const statusIcon = {
    buffered: <HardDriveDownload className="size-3 text-slate-400" />,
    uploading: <Loader2 className="size-3 animate-spin text-amber-400" />,
    acked: <CheckCircle2 className="size-3 text-emerald-400" />,
    error: <XCircle className="size-3 text-red-400" />,
  }[chunk.uploadStatus];

  const statusLabel = {
    buffered: "Buffered",
    uploading: "Uploading",
    acked: "Acked",
    error: "Failed",
  }[chunk.uploadStatus];

  const statusColor = {
    buffered: "text-slate-400",
    uploading: "text-amber-400",
    acked: "text-emerald-400",
    error: "text-red-400",
  }[chunk.uploadStatus];

  return (
    <div className="flex items-center gap-3 rounded border border-white/10 bg-white/5 px-3 py-2 text-xs">
      <span className="w-6 font-mono text-slate-500">#{index + 1}</span>
      <span className="font-mono text-slate-300">{chunk.duration.toFixed(1)}s</span>
      <span className="text-slate-500">16kHz WAV</span>
      <div className={`ml-auto flex items-center gap-1.5 ${statusColor}`}>
        {statusIcon}
        <span>{statusLabel}</span>
      </div>
    </div>
  );
}

// ─── Utterance Bubble ──────────────────────────────────────────────────────────

function UtteranceBubble({
  utterance,
  speakerMap,
}: {
  utterance: Utterance;
  speakerMap: Map<string, number>;
}) {
  const label = speakerLabel(utterance.speaker, speakerMap);
  const colors = speakerColor(utterance.speaker, speakerMap);

  return (
    <div className={`rounded-lg border p-3 ${colors.bg} ${colors.border}`}>
      <div className="mb-1.5 flex items-center gap-2">
        <span className={`size-2 rounded-full ${colors.dot}`} />
        <span className={`text-xs font-semibold ${colors.text}`}>{label}</span>
        <span className="ml-auto text-[10px] text-slate-500">
          {formatMs(utterance.start)} – {formatMs(utterance.end)}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-slate-200">{utterance.text}</p>
    </div>
  );
}

// ─── Page ──────────────────────────────────────────────────────────────────────

export default function RecorderPage() {
  const [deviceId] = useState<string | undefined>();
  const { status, start, stop, pause, resume, chunks, elapsed, stream, sessionId, opfsChunkCount, reconcileOpfs } =
    useRecorder({ chunkDuration: 5, deviceId });

  const [transcriptStatus, setTranscriptStatus] = useState<TranscriptStatus>("idle");
  const [utterances, setUtterances] = useState<Utterance[]>([]);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  const speakerMapRef = useRef(new Map<string, number>());
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  const isRecording = status === "recording";
  const isPaused = status === "paused";
  const isActive = isRecording || isPaused;
  const hasStopped = status === "idle" && chunks.length > 0;

  const handlePrimary = useCallback(() => {
    if (isActive) {
      stop();
    } else {
      start();
    }
  }, [isActive, stop, start]);

  const startTranscription = useCallback(async () => {
    if (!sessionId) return;
    setTranscriptStatus("processing");
    setTranscriptError(null);
    speakerMapRef.current = new Map();

    try {
      const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/transcribe`, {
        method: "POST",
      });
      if (!res.ok) throw new Error("Transcription request failed");

      // Poll for completion
      pollingRef.current = setInterval(async () => {
        try {
          const pollRes = await fetch(`${API_BASE}/api/sessions/${sessionId}/transcript`);
          const data = (await pollRes.json()) as {
            status: string;
            utterances: Utterance[] | null;
          };

          if (data.status === "done" && data.utterances) {
            setUtterances(data.utterances);
            setTranscriptStatus("done");
            if (pollingRef.current) clearInterval(pollingRef.current);
          } else if (data.status === "error") {
            setTranscriptStatus("error");
            setTranscriptError("Transcription failed on the server.");
            if (pollingRef.current) clearInterval(pollingRef.current);
          }
        } catch {
          // continue polling
        }
      }, 3000);
    } catch (err) {
      setTranscriptStatus("error");
      setTranscriptError(err instanceof Error ? err.message : "Unknown error");
    }
  }, [sessionId]);

  // Scroll transcript to bottom when new utterances arrive
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [utterances]);

  // Clear polling on unmount
  useEffect(() => {
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, []);

  // Collect unique speakers for legend
  const uniqueSpeakers = [...new Set(utterances.map((u) => u.speaker))];
  // Rebuild speakerMap so legend is deterministic
  const displaySpeakerMap = new Map<string, number>();
  for (const sp of uniqueSpeakers) speakerLabel(sp, displaySpeakerMap);

  return (
    <div className="container mx-auto flex max-w-2xl flex-col items-center gap-6 px-4 py-8">

      {/* Header */}
      <div className="flex w-full items-center gap-3">
        <Users className="size-5 text-violet-400" />
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Multi-Speaker Recorder</h1>
          <p className="text-xs text-slate-500">1 mic · up to 5 people · English · speaker diarization</p>
        </div>
        {sessionId && (
          <span className="ml-auto truncate text-right font-mono text-[10px] text-slate-600">
            {sessionId.slice(0, 8)}…
          </span>
        )}
      </div>

      {/* Recording Card */}
      <Card className="w-full border-white/10 bg-white/5 backdrop-blur">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-slate-100">
            {isRecording && (
              <span className="relative flex size-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                <span className="relative inline-flex size-2 rounded-full bg-red-500" />
              </span>
            )}
            Recorder
          </CardTitle>
          <CardDescription>16 kHz / 16-bit PCM WAV — chunked every 5 s — OPFS buffered</CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-6">
          {/* Waveform */}
          <div className="overflow-hidden rounded border border-white/10 bg-black/20">
            <LiveWaveform
              active={isRecording}
              processing={isPaused}
              stream={stream}
              height={80}
              barWidth={3}
              barGap={1}
              barRadius={2}
              sensitivity={1.8}
              smoothingTimeConstant={0.85}
              fadeEdges
              fadeWidth={32}
              mode="static"
            />
          </div>

          {/* Timer */}
          <div className="text-center font-mono text-3xl tabular-nums tracking-tight text-slate-100">
            {formatTime(elapsed)}
          </div>

          {/* Controls */}
          <div className="flex items-center justify-center gap-3">
            <Button
              id="record-btn"
              size="lg"
              variant={isActive ? "destructive" : "default"}
              className="gap-2 px-5"
              onClick={handlePrimary}
              disabled={status === "requesting"}
            >
              {isActive ? (
                <>
                  <Square className="size-4" />
                  Stop
                </>
              ) : (
                <>
                  <Mic className="size-4" />
                  {status === "requesting" ? "Requesting…" : "Record"}
                </>
              )}
            </Button>

            {isActive && (
              <Button
                id="pause-btn"
                size="lg"
                variant="outline"
                className="gap-2"
                onClick={isPaused ? resume : pause}
              >
                {isPaused ? (
                  <>
                    <Play className="size-4" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="size-4" />
                    Pause
                  </>
                )}
              </Button>
            )}
          </div>

          {/* OPFS indicator */}
          {opfsChunkCount > 0 && (
            <div className="flex items-center gap-2 rounded border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-300">
              <HardDriveDownload className="size-3" />
              <span>{opfsChunkCount} chunk{opfsChunkCount !== 1 ? "s" : ""} buffered in OPFS — safe against disconnects</span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Chunk Pipeline */}
      {chunks.length > 0 && (
        <Card className="w-full border-white/10 bg-white/5 backdrop-blur">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-slate-100">
                  <div className="flex items-center gap-2">
                    <CloudUpload className="size-4 text-sky-400" />
                    Chunk Pipeline
                  </div>
                </CardTitle>
                <CardDescription>
                  {chunks.filter((c) => c.uploadStatus === "acked").length}/{chunks.length} acked ·{" "}
                  {chunks.filter((c) => c.uploadStatus === "error").length} failed
                </CardDescription>
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="gap-2 bg-sky-500/20 text-sky-300 hover:bg-sky-500/30"
                onClick={reconcileOpfs}
              >
                <RefreshCw className="size-3" />
                Reconcile
              </Button>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {chunks.map((chunk, i) => (
              <ChunkRow key={chunk.id} chunk={chunk} index={i} />
            ))}
          </CardContent>
        </Card>
      )}

      {/* Transcribe Button */}
      {hasStopped && transcriptStatus === "idle" && (
        <Button
          id="transcribe-btn"
          size="lg"
          className="w-full gap-2 bg-violet-600 hover:bg-violet-700"
          onClick={startTranscription}
        >
          <Mic className="size-4" />
          Transcribe &amp; Identify Speakers
        </Button>
      )}

      {/* Transcription Status */}
      {transcriptStatus === "processing" && (
        <Card className="w-full border-white/10 bg-white/5 backdrop-blur">
          <CardContent className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="size-8 animate-spin text-violet-400" />
            <p className="text-sm text-slate-400">Uploading audio to AssemblyAI…</p>
            <p className="text-xs text-slate-600">Detecting speakers &amp; transcribing in English</p>
          </CardContent>
        </Card>
      )}

      {transcriptStatus === "error" && (
        <Card className="w-full border-red-500/30 bg-red-500/10">
          <CardContent className="flex items-center gap-3 py-4">
            <XCircle className="size-5 text-red-400" />
            <div>
              <p className="text-sm font-medium text-red-300">Transcription failed</p>
              <p className="text-xs text-red-500">{transcriptError}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto gap-1 text-red-400"
              onClick={startTranscription}
            >
              <RefreshCw className="size-3" />
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Transcript Panel */}
      {transcriptStatus === "done" && utterances.length > 0 && (
        <Card className="w-full border-white/10 bg-white/5 backdrop-blur">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2 text-slate-100">
                  <CheckCircle2 className="size-4 text-emerald-400" />
                  Transcript
                </CardTitle>
                <CardDescription>
                  {uniqueSpeakers.length} speaker{uniqueSpeakers.length !== 1 ? "s" : ""} detected · {utterances.length} utterances
                </CardDescription>
              </div>
            </div>

            {/* Speaker Legend */}
            <div className="flex flex-wrap gap-2 pt-2">
              {uniqueSpeakers.map((sp) => {
                const colors = speakerColor(sp, displaySpeakerMap);
                return (
                  <span
                    key={sp}
                    className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${colors.bg} ${colors.border} ${colors.text}`}
                  >
                    <span className={`size-1.5 rounded-full ${colors.dot}`} />
                    {speakerLabel(sp, displaySpeakerMap)}
                  </span>
                );
              })}
            </div>
          </CardHeader>

          <CardContent className="flex flex-col gap-3">
            {utterances.map((u, i) => (
              <UtteranceBubble
                key={`${u.speaker}-${u.start}-${i}`}
                utterance={u}
                speakerMap={displaySpeakerMap}
              />
            ))}
            <div ref={transcriptEndRef} />

            <Button
              variant="ghost"
              size="sm"
              className="mt-2 gap-1.5 self-end text-slate-500"
              onClick={() => {
                setUtterances([]);
                setTranscriptStatus("idle");
              }}
            >
              <Trash2 className="size-3" />
              Clear transcript
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
