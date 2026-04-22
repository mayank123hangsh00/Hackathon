/**
 * k6 Load Test — Reliable Chunking Pipeline
 *
 * Target: 300,000 requests to validate the chunking pipeline under heavy load.
 *
 * Run:
 *   k6 run load-test.js
 *
 * Install k6: https://k6.io/docs/get-started/installation/
 */

import http from "k6/http";
import { check, sleep } from "k6";
import { randomBytes } from "k6/crypto";
import { uuidv4 } from "https://jslib.k6.io/k6-utils/1.4.0/index.js";

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";

export const options = {
  scenarios: {
    chunk_uploads: {
      executor: "constant-arrival-rate",
      rate: 5000,       // 5,000 req/s
      timeUnit: "1s",
      duration: "1m",   // → 300K requests in 60s
      preAllocatedVUs: 500,
      maxVUs: 1000,
    },
  },
  thresholds: {
    // 99% of requests must complete within 500ms
    http_req_duration: ["p(99)<500"],
    // Less than 0.1% failure rate
    http_req_failed: ["rate<0.001"],
  },
};

// One session per VU — created at VU startup
export function setup() {
  const res = http.post(`${BASE_URL}/api/sessions`);
  check(res, { "session created": (r) => r.status === 200 });
  const { sessionId } = res.json();
  return { sessionId };
}

export default function (data) {
  const { sessionId } = data;
  const chunkIndex = __ITER;
  const chunkId = uuidv4();

  // Generate a minimal valid WAV header + 1KB of dummy PCM audio data
  const wavHeader = buildMinimalWavHeader(1024);
  const pcmData = randomBytes(1024);
  const wavBlob = new Uint8Array(wavHeader.length + pcmData.length);
  wavBlob.set(wavHeader, 0);
  wavBlob.set(new Uint8Array(pcmData), wavHeader.length);

  const formData = {
    audio: http.file(wavBlob.buffer, `chunk-${chunkIndex}.wav`, "audio/wav"),
    sessionId: sessionId,
    chunkId: chunkId,
    chunkIndex: String(chunkIndex),
  };

  const res = http.post(`${BASE_URL}/api/chunks/upload`, formData);

  check(res, {
    "status 200": (r) => r.status === 200,
    "acked": (r) => {
      try {
        return r.json("ok") === true;
      } catch {
        return false;
      }
    },
  });

  // Minimal think-time to simulate real chunk cadence (5s chunks)
  sleep(0.001);
}

/**
 * Builds a minimal valid 44-byte WAV header for 1-channel 16kHz 16-bit PCM.
 * This keeps k6 from needing any external file reads.
 */
function buildMinimalWavHeader(dataLength) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const enc = new TextEncoder();
  const writeStr = (offset, str) => {
    const bytes = enc.encode(str);
    bytes.forEach((b, i) => view.setUint8(offset + i, b));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);        // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataLength, true);

  return new Uint8Array(header);
}
