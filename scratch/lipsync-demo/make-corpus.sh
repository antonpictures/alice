#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p corpus
i=0
while IFS= read -r line; do
  [ -n "$line" ] || continue
  i=$((i + 1))
  n=$(printf "%02d" "$i")
  say -o "corpus/$n.aiff" "$line"
  afconvert -f WAVE -d LEI16@16000 -c 1 "corpus/$n.aiff" "corpus/$n.wav"
  printf '%s' "$line" > "corpus/$n.txt"
  rm -f "corpus/$n.aiff"
done < demo.txt
echo "corpus: $i utterances"
