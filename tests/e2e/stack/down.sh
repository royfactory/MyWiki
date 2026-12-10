#!/usr/bin/env bash
# 세아리브로 E2E 격리 스택 내리기. 이 스크립트가 띄운 pid와 e2e 컨테이너(sae-a-libro-e2e-*)만 정리한다.
# 사용: tests/e2e/stack/down.sh [--keep-containers] [--purge-web]
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
KEEP=0; PURGE=0
for a in "$@"; do case "$a" in --keep-containers) KEEP=1;; --purge-web) PURGE=1;; esac; done
for f in "$LIBRO_E2E_STATE"/*.pid; do
  [ -f "$f" ] || continue
  pid=$(cat "$f")
  # pid 재사용 방지: 우리 명령줄인지 확인 후 종료
  if [ -r "/proc/$pid/cmdline" ] && tr '\0' ' ' <"/proc/$pid/cmdline" | grep -qE "dist/main.js|serve-proxied.mjs"; then
    kill "$pid" 2>/dev/null || true
  fi
  rm -f "$f"
done
# 종료 대기(고정 10초)
for _ in $(seq 1 10); do
  busy=0
  for p in 4300 4301 4302 4303 4313 5290; do (exec 3<>/dev/tcp/127.0.0.1/$p) 2>/dev/null && busy=1; done
  [ "$busy" = 0 ] && break; sleep 1
done
if [ "$KEEP" = 0 ]; then
  docker rm -f "$LIBRO_E2E_PG_CONTAINER" "$LIBRO_E2E_REDIS_CONTAINER" >/dev/null 2>&1 || true
fi
[ "$PURGE" = 1 ] && rm -rf "$LIBRO_E2E_WEB_DIR"
echo "[e2e-stack] down (containers $([ "$KEEP" = 1 ] && echo kept || echo removed))"
