#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
receiver=
cleanup() { [[ -z "$receiver" ]] || kill "$receiver" 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT
port=${GRAF_RTMP_PORT:-19351}
ffmpeg -nostdin -loglevel warning -listen 1 -timeout 600 -i "rtmp://127.0.0.1:$port/live/sync" -c copy "$work/input.flv" >"$work/receive.log" 2>&1 &
receiver=$!
TEST_RUNNER_SYNC_RTMP_PORT="$port" TEST_RUNNER_SYNC_DELAY=0 TEST_RUNNER_GRAF_RTMP=1 \
 xcodebuild test -scheme CourtsideCamera -parallel-testing-enabled NO \
 -only-testing:CourtsideCameraTests/SyncedStartTests/testAgainstAnRTMPServer "$@"
wait "$receiver" || true
receiver=
ffmpeg -v error -i "$work/input.flv" -map 0:v -c copy -f hls -hls_time 2 -hls_list_size 0 "$work/out.m3u8"
node --input-type=module - "$root" "$work" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [, , root, dir] = process.argv;
const { scoreboardOf } = await import(pathToFileURL(join(root, 'api/dist/scoreboard.js')));
const segments = readdirSync(dir).filter(f => /^out\d+\.ts$/.test(f)).sort();
assert.ok(segments.length > 0, 'no HLS segments');
let count = 0;
for (const file of segments) {
  const record = scoreboardOf(readFileSync(join(dir, file)), file);
  if (!record) continue;
  const anchors = record.matchAnchors;
  if (anchors.length > 1) {
    const [p0, t0] = anchors[0];
    for (const [p, t] of anchors) assert.ok(Math.abs((p-p0)*1000 - (t-t0)) < 80, `${file}: PTS and anchor diverged`);
  }
  count += anchors.length;
  assert.ok(record.changes.some(([, k, v]) => k === 'own' && v === 0));
  assert.ok(record.changes.some(([, k, v]) => k === 'opponent' && v === 8));
}
assert.ok(count >= 5, `only ${count} anchors`);
console.log(`Verified ${count} RTMP/HLS anchors against video PTS`);
JS
