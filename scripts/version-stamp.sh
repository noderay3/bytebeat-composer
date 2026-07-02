#!/bin/bash
# Stamp the current git hash into index.html <title> and src/index.mjs.
# Run before `npm start` to keep the version current.
set -e
cd "$(dirname "$0")/.."
HASH=$(git rev-parse --short HEAD)
sed -i '' "s/Bytebeat radio · [a-f0-9]*/Bytebeat radio · $HASH/" index.html
sed -i '' "s/Bytebeat radio · [a-f0-9]*/Bytebeat radio · $HASH/" src/index.mjs
echo "version-stamp: $HASH"
