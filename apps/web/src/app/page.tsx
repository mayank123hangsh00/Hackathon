"use client";

import Link from "next/link";
import { Mic, Users } from "lucide-react";

export default function Home() {
  return (
    <div className="flex min-h-[80vh] flex-col items-center justify-center gap-6 px-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="flex size-16 items-center justify-center rounded-2xl bg-violet-500/20 ring-1 ring-violet-500/30">
          <Mic className="size-8 text-violet-400" />
        </div>
        <h1 className="text-2xl font-bold text-slate-100">Swades Recorder</h1>
        <p className="max-w-sm text-sm text-slate-400">
          1 mic · up to 5 people · zero-data-loss chunked pipeline · English speaker diarization
        </p>
      </div>

      <Link
        href="/recorder"
        className="flex items-center gap-2 rounded-lg bg-violet-600 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-violet-700"
      >
        <Users className="size-4" />
        Open Recorder
      </Link>
    </div>
  );
}
