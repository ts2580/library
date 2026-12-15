#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$root"
pid_file="$root/.bookshelf.pid"
log_file="$root/.bookshelf.log"
runner="$root/scripts/dev-all.mjs"
command=${1:-}
mode=${2:-}

if [[ $# -gt 2 || ! "$command" =~ ^(start|stop|status)$ ]] ||
   [[ -n "$mode" && ( "$command" != start || "$mode" != --dev ) ]]; then
  echo "사용법: ./start.sh [--dev] | ./stop.sh | npm run status:bg" >&2
  exit 1
fi
if [[ "$(uname -s)" != Linux ]] || ! command -v flock >/dev/null; then
  echo "백그라운드 스크립트는 Linux의 Bash와 flock(util-linux)이 필요합니다." >&2
  exit 1
fi

# Serialize starts and stops. Children must not inherit this lock descriptor.
exec 9>"$root/.bookshelf.lock"
flock -w 20 9 || { echo "다른 시작/종료 명령이 진행 중입니다." >&2; exit 1; }

pid=""
[[ ! -f "$pid_file" ]] || read -r pid < "$pid_file" || true
running() {
  [[ "$pid" =~ ^[0-9]+$ && "$pid" -gt 1 && -r "/proc/$pid/cmdline" ]] || return 1
  local -a args=()
  mapfile -d '' -t args < "/proc/$pid/cmdline" 2>/dev/null || return 1
  # Check the exact runner path before signalling a possibly reused PID.
  [[ "${args[1]:-}" == "$runner" && "${args[2]:-}" == --background ]] && kill -0 "$pid" 2>/dev/null
}

stop_running() {
  echo "기존 웹·워커를 종료합니다 (PID $pid)."
  if ! kill -TERM "$pid" 2>/dev/null && running; then
    echo "종료 신호를 보내지 못했습니다 (PID $pid)." >&2
    return 1
  fi
  for ((attempt=0; attempt<150; attempt++)); do
    if ! running; then
      rm -f -- "$pid_file"
      echo "웹·워커를 종료했습니다."
      return 0
    fi
    sleep 0.1
  done
  echo "종료 대기 시간을 초과했습니다. 로그를 확인하세요: $log_file" >&2
  return 1
}

case "$command" in
  start)
    command -v node >/dev/null || { echo "Node.js 22 이상이 필요합니다." >&2; exit 1; }
    [[ -f node_modules/next/dist/bin/next ]] || { echo "먼저 npm ci를 실행하세요." >&2; exit 1; }
    args=(--background)
    if [[ "$mode" != --dev ]]; then
      [[ -s .next/BUILD_ID ]] || { echo "먼저 npm run build를 실행하세요. 개발 실행: ./start.sh --dev" >&2; exit 1; }
      args+=(--production)
    fi
    # Validate the new mode before stopping the current instance under the same lock.
    if running; then
      stop_running
    fi
    # nohup survives terminal closure; the supervisor stops both process groups.
    nohup node "$runner" "${args[@]}" </dev/null >>"$log_file" 2>&1 9>&- &
    pid=$!
    printf '%s\n' "$pid" > "$pid_file"
    # Report immediate failures (occupied port, invalid config, worker lock).
    for ((attempt=0; attempt<30; attempt++)); do
      sleep 0.1
      if ! running; then
        rm -f -- "$pid_file"
        echo "시작에 실패했습니다. 로그: $log_file" >&2
        tail -n 25 "$log_file" >&2
        exit 1
      fi
    done
    echo "웹·워커 백그라운드 프로세스를 시작했습니다 (PID $pid, ${mode:---production})."
    echo "로그: tail -f $log_file"
    ;;
  stop)
    if ! running; then
      rm -f -- "$pid_file"
      echo "이 스크립트로 실행한 프로세스가 없습니다."
      exit 0
    fi
    stop_running
    ;;
  status)
    if running; then
      echo "백그라운드 프로세스 실행 중 (PID $pid). 로그: $log_file"
    else
      echo "이 스크립트로 실행한 프로세스가 없습니다."
      exit 1
    fi
    ;;
esac
