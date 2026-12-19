#!/bin/sh
# Builds the Phase 1 oracle corpus: known text -> WAV, one line per utterance.
# Uses the system `say` voice (the scratch avatar prototype does the same) so the
# corpus is reproducible on any Mac; Rhubarb reads the text from the matching .txt.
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
done <<'EOF'
mama made a map
puma boom boom
ship shape sushi
wow the moon moves
hmm hmm
banana and apple
Peter put a big book on the table
she says yes thanks okay
EOF
echo "corpus: $i utterances"
