#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  printf '%s\n' 'Usage: scripts/package-release.sh OUTPUT_DIRECTORY [GIT_REVISION]' >&2
  exit 2
fi

repository=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
revision=$(git -C "$repository" rev-parse --verify "${2:-HEAD}^{commit}")
mkdir -p "$1"
output=$(cd "$1" && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/source" "$work/bundle"
git -C "$repository" archive "$revision" | tar -x -C "$work/source"

cd "$work/source"
(cd web && bun install --frozen-lockfile && bun run typecheck && bun test && bun run build)
bundle="$work/bundle"
mkdir -p "$bundle/bin" "$bundle/web" "$bundle/scripts"
cp Containerfile .dockerignore "$bundle/"
cp -R web/dist "$bundle/web/"
cp -R scripts/user-units "$bundle/scripts/"
cp scripts/export-linux-app-catalog.py "$bundle/scripts/"
printf '%s\n' "$revision" > "$bundle/SOURCE_COMMIT"

for arch in amd64 arm64; do
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -mod=readonly -trimpath -o "$bundle/bin/osota-linux" ./cmd/osota
  asset="osota-linux-$arch.tar.gz"
  tar -czf "$output/$asset" -C "$bundle" .
  (
    cd "$output"
    if command -v sha256sum >/dev/null; then
      sha256sum "$asset"
    else
      shasum -a 256 "$asset"
    fi
  ) > "$output/$asset.sha256"
done
