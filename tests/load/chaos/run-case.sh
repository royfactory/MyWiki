#!/usr/bin/env bash
# 장애 시험 한 건 (부하 인스턴스에서만). 편집 클라이언트를 띄우고 그동안 프로세스·컨테이너를 죽였다가 살린다.
#   tests/load/chaos/run-case.sh <case>
#   case: collab-kill | collab-kill-window | collab-term | redis-stop | api-kill | worker-kill | db-restart | collab2-kill
# 결과: /tmp/libro-load/results/chaos-<case>-*.json + 이 스크립트의 DB 확인 줄
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
INST="$ROOT/tests/load/instance.sh"
CASE="${1:?case}"
PG=sae-a-libro-load-pg
REDIS=sae-a-libro-load-redis
psqlq() { docker exec -i "$PG" psql -U libro -d libro_load -At -c "$1"; }
wait_ready() { # <url> <초>
  for _ in $(seq 1 "$2"); do curl -fs -o /dev/null "$1" && return 0; sleep 1; done; echo "not ready: $1" >&2; return 1
}
PREFIX="chaos-$CASE-$(date +%s)"
if [[ "$CASE" == collab-kill-window ]]; then
  # 재전송 없는 최악의 경우: 편집 15초 뒤 collab SIGKILL, 클라이언트는 문서를 버린다 → DB에 남은 것과의 시간 차이
  node "$HERE/loss-window.mjs" > "/tmp/libro-load/chaos-$CASE.out" 2>&1 &
  CLIENT=$!
  sleep 15
  echo "[$CASE] fault at $(date +%T)"
  "$INST" kill collab; sleep 2; "$INST" start collab
  wait "$CLIENT" || true
  tail -15 "/tmp/libro-load/chaos-$CASE.out"
  exit 0
fi
EXTRA=()
case "$CASE" in
  collab2-kill) "$INST" start collab2; wait_ready 127.0.0.1:4404/readyz 30
    EXTRA=(URLS=ws://127.0.0.1:4403/collab,ws://127.0.0.1:4404/collab CLIENTS=6) ;;
  api-kill) EXTRA=(API_WRITES=1) ;;
esac

node "$HERE/chaos-edit.mjs" CASE="$CASE" PREFIX="$PREFIX" DURATION_S=40 PAGE_INDEX="${PAGE_INDEX:-0}" "${EXTRA[@]}" > "/tmp/libro-load/chaos-$CASE.out" 2>&1 &
CLIENT=$!
sleep 10
echo "[$CASE] fault at $(date +%T)"
case "$CASE" in
  collab-kill)  "$INST" kill collab; sleep 3; "$INST" start collab ;;
  collab-term)  "$INST" stop collab; sleep 3; "$INST" start collab ;;
  redis-stop)   docker stop "$REDIS" >/dev/null; sleep 10; docker start "$REDIS" >/dev/null ;;
  api-kill)     "$INST" kill api; sleep 8; "$INST" start api ;;
  worker-kill)
    psqlq "INSERT INTO jobs (id, type, payload) SELECT gen_random_uuid(), 'noop', '{}' FROM generate_series(1, 3000)" >/dev/null
    sleep 1; "$INST" kill worker; sleep 10; "$INST" start worker ;;
  db-restart)   docker restart -t 5 "$PG" >/dev/null ;;
  collab2-kill) "$INST" kill collab ;;   # 4403을 죽이고 4404만 남긴다 (끝나고 다시 띄운다)
  *) echo "unknown case $CASE" >&2; kill "$CLIENT"; exit 1 ;;
esac
echo "[$CASE] recovered at $(date +%T)"
wait "$CLIENT" || true
tail -40 "/tmp/libro-load/chaos-$CASE.out"
[[ "$CASE" == collab2-kill ]] && { "$INST" start collab; "$INST" stop collab2; }
wait_ready 127.0.0.1:4400/api/v1/readyz 60
echo "readyz api: $(curl -s -o /dev/null -w '%{http_code}' 127.0.0.1:4400/api/v1/readyz) collab: $(curl -s -o /dev/null -w '%{http_code}' 127.0.0.1:4403/readyz) worker: $(curl -s -o /dev/null -w '%{http_code}' 127.0.0.1:4402/readyz)"
if [[ "$CASE" == api-kill ]]; then
  echo "api pages: $(psqlq "SELECT count(*) || ' rows / ' || count(DISTINCT title) || ' distinct' FROM pages WHERE title LIKE '$PREFIX-%'")"
fi
if [[ "$CASE" == worker-kill ]]; then
  for _ in $(seq 1 60); do n=$(psqlq "SELECT count(*) FROM jobs WHERE type = 'noop'"); [[ "$n" == 0 ]] && break; sleep 1; done
  echo "jobs left: $(psqlq "SELECT count(*) FROM jobs WHERE type = 'noop'") dead: $(psqlq "SELECT count(*) FROM jobs WHERE dead_at IS NOT NULL")"
fi
echo "unpublished-check events(last 5m): $(psqlq "SELECT count(*) FROM events WHERE created_at > now() - interval '5 minutes'")"
