#!/bin/sh
set -eu
runtime=node-v26.15.1-darwin-arm64
archive="build/$runtime.tar.gz"
if [ ! -f "$archive" ]; then
  curl --proto '=https' -fsSL "https://nodejs.org/dist/v26.15.1/$runtime.tar.gz" -o "$archive"
fi
echo "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C build "$runtime/bin/node" "$runtime/LICENSE"
mkdir -p "$1/Helpers"
cp "build/$runtime/bin/node" "$1/Helpers/node"
cp "build/$runtime/LICENSE" "$1/Resources/Node-LICENCE"
codesign --verify --strict "$1/Helpers/node"
