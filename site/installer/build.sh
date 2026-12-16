#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export TZ=UTC
install -m 0644 files_formlab.xml user.css "$work/"
touch -t 202601010000 "$work/"*
(cd "$work" && zip -q -0 -X formlab-1.0.0.zip files_formlab.xml user.css)
mv "$work/formlab-1.0.0.zip" .
sha256sum formlab-1.0.0.zip
