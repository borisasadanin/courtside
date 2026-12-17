#!/bin/bash
# Run from camera after xcodegen generate. Pass xcodebuild destination and
# other options, e.g. ./test-sync.sh -destination 'platform=iOS Simulator,id=...'
set -euo pipefail
work=$(mktemp -d)
receiver=
cleanup() {
    if [[ -n "$receiver" ]]; then kill "$receiver" 2>/dev/null || true; fi
    rm -rf "$work"
}
trap cleanup EXIT
port=${SYNC_RTMP_PORT:-19350}
for from in 0 4.27; do
    file="$work/$from.flv"
    ffmpeg -nostdin -loglevel warning -listen 1 -timeout 600 \
        -i "rtmp://127.0.0.1:$port/live/sync" -c copy "$file" >"$work/receive.log" 2>&1 &
    receiver=$!
    TEST_RUNNER_SYNC_RTMP_PORT="$port" TEST_RUNNER_SYNC_AUDIO_FROM="$from" TEST_RUNNER_SYNC_DELAY=1 \
        xcodebuild test -scheme CourtsideCamera -parallel-testing-enabled NO \
        -only-testing:CourtsideCameraTests/SyncedStartTests/testAgainstAnRTMPServer "$@"
    # A closed RTMP socket can give ffmpeg an I/O error even on a complete file.
    wait "$receiver" || true
    receiver=
    ffmpeg -nostdin -i "$file" -vf blackdetect=d=0.1 -af silencedetect=d=0.3 \
        -f null - >"$work/measure.log" 2>&1
    awk -v from="$from" '
        /black_start:/ && !seenFlash { sub(/.*black_end:/, ""); flash = $1 + 0; seenFlash = 1 }
        /silence_end:/ && !seenTone { sub(/.*silence_end:/, ""); tone = $1 + 0; seenTone = 1 }
        END {
            if (!(flash > 0 && tone > 0)) { print "Missing tone or flash"; exit 1 }
            printf "Microphone from %.2fs, tone %.3fs, flash %.3fs, delta %.1fms\n", from, tone, flash, (tone-flash)*1000
            if ((tone-flash)^2 > (2/30)^2) exit 1
        }
    ' "$work/measure.log"
done
