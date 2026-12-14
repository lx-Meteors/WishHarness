#!/usr/bin/env bash
set -euo pipefail

VERSION="${1:?Usage: snapshot.sh <version-tag>}"
DEST_DIR="/cursor/stores/self/docs/wishharness"
mkdir -p "$DEST_DIR"

git bundle create "$DEST_DIR/wishharness.bundle" --all
git archive --format=zip --prefix="wishharness-${VERSION}/" -o "$DEST_DIR/wishharness-${VERSION}.zip" HEAD
cp "$DEST_DIR/wishharness-${VERSION}.zip" "$DEST_DIR/wishharness-latest.zip"
ls -lh "$DEST_DIR/wishharness.bundle" "$DEST_DIR/wishharness-${VERSION}.zip"
