#!/bin/bash
# Invoice Tool — double-click this file; it opens in your browser
cd "$(dirname "$0")" || exit 1
PORT=8731
while lsof -i tcp:$PORT >/dev/null 2>&1; do PORT=$((PORT+1)); done
echo "Invoice Tool: http://localhost:$PORT/"
echo "Press Ctrl+C in this window to stop it."
python3 -m http.server "$PORT" >/dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1
open "http://localhost:$PORT/"
wait $SRV
