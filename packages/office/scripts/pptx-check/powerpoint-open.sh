#!/bin/zsh
# usage: powerpoint-open.sh <file.pptx> [pdf-out-dir]
# Opens a deck in PowerPoint (inside its sandbox container), fails if it does not open cleanly
# within the timeout (a repair prompt blocks opening), exports a PDF, and closes it unsaved.
# A slow first open (PowerPoint starting, a deck with charts) can time out: run a FAIL again
# before believing it. Quit PowerPoint when done if it was not running before.
set -u
in=$1
outdir=${2:-}
box=~/Library/Containers/com.microsoft.Powerpoint/Data/Documents/pulpo-pres
mkdir -p $box
name=$(basename "$in")
cp "$in" "$box/$name"
osascript -e "tell application \"Microsoft PowerPoint\" to open POSIX file \"$box/$name\"" >/dev/null 2>&1 &
ok=0
limit=80; pgrep -x "Microsoft PowerPoint" >/dev/null || limit=120
for i in $(seq 1 $limit); do
  if timeout 5 osascript -e 'tell application "Microsoft PowerPoint" to get name of every presentation' 2>/dev/null | grep -q "$name"; then ok=1; break; fi
  sleep 0.5
done
if [[ $ok == 0 ]]; then
  # A repair prompt blocks the open: quit PowerPoint without saving so nothing is left open.
  timeout 30 osascript -e 'tell application "Microsoft PowerPoint" to quit saving no' >/dev/null 2>&1
  sleep 3
  pgrep -x "Microsoft PowerPoint" >/dev/null && pkill -x "Microsoft PowerPoint"
  echo "FAIL $name (did not open cleanly: repair prompt)"; exit 1
fi
if [[ -n "$outdir" ]]; then
  pdf="$box/${name%.pptx}.pdf"
  rm -f "$pdf"
  timeout 120 osascript -e "tell application \"Microsoft PowerPoint\" to save presentation \"$name\" in POSIX file \"$pdf\" as save as PDF" >/dev/null 2>&1
  mkdir -p "$outdir" && cp "$pdf" "$outdir/" 2>/dev/null
fi
slides=$(timeout 10 osascript -e "tell application \"Microsoft PowerPoint\" to get count of slides of presentation \"$name\"" 2>/dev/null)
timeout 20 osascript -e "tell application \"Microsoft PowerPoint\" to close presentation \"$name\" saving no" >/dev/null 2>&1
echo "OK $name slides=$slides"
