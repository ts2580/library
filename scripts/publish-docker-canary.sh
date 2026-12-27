#!/usr/bin/env bash
# Run manually after loading both images from a trusted Docker canary run.
set -euo pipefail
cd "$(dirname "$0")/.."
repo=trstyq/bookshelf
version=$(node -p "require('./package.json').version")
revision=$(git rev-parse HEAD)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+-canary\.[0-9]+$ ]] || { echo "Expected a canary version" >&2; exit 1; }
[[ "$(docker compose -f compose.canary.yaml config --images | sort -u)" == "$repo:$version" ]]
for arch in amd64 arm64; do
  image="bookshelf:test-$arch"
  metadata=$(docker image inspect "$image" --format '{{.Os}}/{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.opencontainers.image.version"}}')
  [[ "$metadata" == "linux/$arch $revision $version" ]] || { echo "Unexpected $image metadata: $metadata" >&2; exit 1; }
done

sources=()
for arch in amd64 arm64; do
  tag="$repo:$version-$arch"
  docker tag "bookshelf:test-$arch" "$tag"
  docker push "$tag"
  digest=$(docker buildx imagetools inspect "$tag" --format '{{.Manifest.Digest}}')
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  sources+=("$repo@$digest")
done
docker buildx imagetools create -t "$repo:$version" -t "$repo:canary" "${sources[@]}"
docker buildx imagetools inspect "$repo:$version"
