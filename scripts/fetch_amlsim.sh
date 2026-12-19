#!/usr/bin/env bash
# Fetch IBM AMLSim's published sample outputs (Apache-2.0) for external validation.
# Raw data lands in ml/data/ (git-ignored) and is never committed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/ml/data/amlsim-src"
OUT="$ROOT/ml/data/amlsim"
COMMIT="7338a4bcb1af9bcfea2201ad7daccfe2a4d569ca"   # IBM/AMLSim master, pinned
if [ ! -d "$SRC/.git" ]; then
  git init -q "$SRC"
  git -C "$SRC" remote add origin https://github.com/IBM/AMLSim.git
fi
git -C "$SRC" fetch -q --depth 1 origin "$COMMIT"
git -C "$SRC" checkout -q FETCH_HEAD -- sample LICENSE
mkdir -p "$OUT"
for f in "$SRC"/sample/20K_*.tgz; do tar -xzf "$f" -C "$OUT"; done
cp "$SRC/LICENSE" "$OUT/LICENSE.AMLSim"
ls "$OUT"
