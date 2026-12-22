#!/usr/bin/env bash
# Local Swift -> H.264 -> HLS -> Courtside contract probe. Run after the API build.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
probe=$(mktemp -d)
trap 'rm -rf "$probe"' EXIT

cat > "$probe/main.swift" <<'SWIFT'
import Foundation

let index = Int(CommandLine.arguments[1])!
let state = CameraScoreboardSEI.State(
    synced: true, away: false,
    home: .init(value: 0, ageMilliseconds: 0), visitor: .init(value: 8, ageMilliseconds: 0),
    period: .init(value: 2, ageMilliseconds: 0),
    clock: .init(hundredths: 5950, direction: 0, step: 1, ageMilliseconds: 0),
    anchor: .some(12000 + index * 200)
)
try FileHandle.standardOutput.write(contentsOf: CameraScoreboardSEI.annexB(state))
SWIFT
swiftc "$root/camera/CourtsideCamera/Services/CameraScoreboardSEI.swift" "$probe/main.swift" -o "$probe/emit-sei"
ffmpeg -v error -f lavfi -i 'testsrc2=size=320x180:rate=30' -t 6 -an \
  -c:v libx264 -bf 0 -g 60 -sc_threshold 0 -x264-params 'aud=1:slices=1' -f h264 "$probe/raw.h264"

python3 - "$probe" <<'PYTHON'
import pathlib
import re
import subprocess
import sys

directory = pathlib.Path(sys.argv[1])
source = (directory / 'raw.h264').read_bytes()
starts = list(re.finditer(b'\x00\x00\x00?\x01', source))
frames = 0
with (directory / 'sei.h264').open('wb') as output:
    for i, start in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else len(source)
        kind = source[start.end()] & 31
        if kind in (1, 5):
            if frames % 6 == 0:
                output.write(subprocess.check_output([directory / 'emit-sei', str(frames // 6)]))
            frames += 1
        output.write(source[start.start():end])
assert frames == 180, frames
PYTHON

ffmpeg -v error -fflags +genpts -framerate 30 -i "$probe/sei.h264" \
  -f lavfi -i 'sine=frequency=440:sample_rate=48000' -map 0:v -map 1:a -c:v copy -c:a aac \
  -t 6 -f hls -hls_time 2 -hls_list_size 0 "$probe/with-data.m3u8"
ffmpeg -v error -fflags +genpts -framerate 30 -i "$probe/raw.h264" -c:v copy \
  -t 6 -f hls -hls_time 2 -hls_list_size 0 "$probe/without-data.m3u8"

node --input-type=module - "$root" "$probe" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const [, , root, directory] = process.argv;
const { scoreboardOf } = await import(pathToFileURL(join(root, 'api/dist/scoreboard.js')));
const records = [0, 1, 2].map(i => scoreboardOf(readFileSync(join(directory, `with-data${i}.ts`)), `probe${i}.ts`));
const anchors = records.flatMap(record => record.matchAnchors);
assert.equal(anchors.length, 30);
for (const [[position, timestamp], index] of anchors.map((anchor, i) => [anchor, i])) {
    assert.equal(timestamp, 12000 + index * 200);
    assert.ok(Math.abs(position * 1000 - index % 10 * 200) <= 1);
}
for (const record of records) {
    assert.ok(record.changes.some(([, key, value]) => key === 'own' && value === 0));
    assert.ok(record.changes.some(([, key, value]) => key === 'opponent' && value === 8));
    assert.ok(record.changes.some(([, key, value]) => key === 'clock' && value[0] === 5950 && value[1] === 0));
}
assert.equal(scoreboardOf(readFileSync(join(directory, 'without-data0.ts')), 'control.ts'), null);
console.log('30 of 30 frame anchors verified through Swift, FFmpeg and Courtside; control segment had no scoreboard');
JS
