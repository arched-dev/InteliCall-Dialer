#!/bin/sh
# Builds the Chrome Web Store zip from an explicit list, so nothing else can end up in it.
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')).version")
out="dist/intelicall-dialer-$version.zip"
mkdir -p dist
rm -f "$out"
zip -q -X -MM "$out" manifest.json background.js js/phone.js js/content.js html/popup.html html/popup.js css/popup.css \
  images/icon-16.png images/icon-32.png images/icon-48.png images/icon-128.png
echo "$out"
