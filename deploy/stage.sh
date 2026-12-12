#!/bin/sh
# Run from the project root on macOS with bsdtar.
set -eu
mkdir -p .tools/libc
if [ ! -f .tools/relate-linux-amd64 ]; then
  curl -fsSL https://github.com/relatedb/relate/releases/download/v1.6.0/relate-linux-amd64 -o .tools/relate-linux-amd64
fi
if [ ! -f .tools/libc.deb ]; then
  curl -fsSL https://deb.debian.org/debian/pool/main/g/glibc/libc6_2.36-9+deb12u14_amd64.deb -o .tools/libc.deb
fi
echo 'ba4f88f73dbc3ae9055f3c20f4523bfdbaf1ad13ff95e258924f77d20b4fbedf  .tools/libc.deb' | shasum -a 256 -c -
tar -xOf .tools/libc.deb data.tar.xz | tar -xJf - -C .tools/libc
python3 deploy/prepare.py
