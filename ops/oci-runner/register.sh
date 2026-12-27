#!/bin/bash
set -euo pipefail
[[ ! -e .runner ]] || { echo 'Runner already configured' >&2; exit 1; }
[[ $(uname -m) == aarch64 ]]
IFS= read -r token
[[ -n $token ]]
./config.sh --unattended --url https://github.com/ts2580/library \
  --name bookshelf-oci-arm64 --labels docker,dind,bookshelf \
  --work _work --token "$token"
