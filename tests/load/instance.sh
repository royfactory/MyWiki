#!/usr/bin/env bash
# 세아리브로 부하·장애 테스트용 별도 인스턴스 (사용자 개발 서버 4200대·5280, QA 스택 4300대·5434·6381과 분리)
#
#   tests/load/instance.sh up               # build + infra + seed + start all (처음 한 번)
#   tests/load/instance.sh down             # 프로세스 정지 + load 전용 컨테이너 2개 삭제 + dist-load 삭제
#   tests/load/instance.sh build            # apps/server/dist-load (dev의 tsc --watch가 dist를 고치므로 분리)
#   tests/load/instance.sh infra            # pg 컨테이너 sae-a-libro-load-pg(5435, DB libro_load) + redis sae-a-libro-load-redis(6382) + 마이그레이션 + 기본 시드
#   tests/load/instance.sh seed             # 대량 시드 (사용자 5,000 · 페이지 30만 · search_docs) — prep/bulk-seed.sql
#   tests/load/instance.sh start [api|gateway|worker|collab|collab2|all]
#   tests/load/instance.sh stop  [역할|all]   # SIGTERM (드레인)
#   tests/load/instance.sh kill  [역할]       # SIGKILL (장애)
#   tests/load/instance.sh status
#
# 포트: api 4400 · gateway 4401 · worker 4402 · collab 4403(내부 4413) · collab2 4404(내부 4414, RT-08 2인스턴스 시험용)
# 부하 인스턴스 전용 설정: LIBRO_TRUST_PROXY=1 (로그인 IP 한도 30/분을 사용자별 X-Forwarded-For로 나눔). 한도 값은 바꾸지 않는다
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SERVER="$ROOT/apps/server"
RUN="${LIBRO_LOAD_RUN_DIR:-/tmp/libro-load}"
mkdir -p "$RUN/logs" "$RUN/pids"

PG_CONTAINER=sae-a-libro-load-pg
REDIS_CONTAINER=sae-a-libro-load-redis
PG_PORT=5435
REDIS_PORT=6382
DB=libro_load

export NODE_ENV=development
export LIBRO_LOG_LEVEL="${LIBRO_LOG_LEVEL:-warn}"
export LIBRO_API_PORT=4400
export LIBRO_GATEWAY_PORT=4401
export LIBRO_WORKER_PORT=4402
export LIBRO_COLLAB_PORT=4403
export LIBRO_COLLAB_INTERNAL_PORT=4413
export LIBRO_COLLAB_INTERNAL_URL=http://127.0.0.1:4413
export LIBRO_BIND_HOST=127.0.0.1
export LIBRO_BASE_PATH=/
export LIBRO_WEB_ORIGIN=http://localhost:5273
export LIBRO_DATABASE_URL="postgres://libro:libro@localhost:$PG_PORT/$DB"
export LIBRO_REDIS_URL="redis://localhost:$REDIS_PORT"
export LIBRO_INTERNAL_TOKEN=libro-load-internal-token-0123456789abcdef
export LIBRO_JWT_SECRET=libro-load-jwt-secret-0123456789abcdefghij
export LIBRO_DEV_LOGIN=true
export LIBRO_COOKIE_SECURE=false
export LIBRO_SEED_PASSWORD=libro-load-1234
export LIBRO_MAIL_DRIVER=memory
export LIBRO_MAIL_ALLOWED_DOMAINS=sae-a.test
# 스토리지는 개발 SeaweedFS(8433)의 별도 버킷 (파일 시험은 하지 않는다)
export LIBRO_S3_ENDPOINT=http://localhost:8433
export LIBRO_S3_BUCKET=libro-load
export LIBRO_S3_ACCESS_KEY=libro-dev
export LIBRO_S3_SECRET_KEY=libro-dev-secret
export LIBRO_TRUST_PROXY=1

ROLES="api gateway worker collab"
roles() { if [[ "${1:-all}" == all ]]; then echo $ROLES; else echo "$1"; fi; }
pid_of() { [[ -f "$RUN/pids/$1" ]] && cat "$RUN/pids/$1" || true; }
alive() { local p; p=$(pid_of "$1"); [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; }
psql_load() { docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -q -U libro -d "$DB" "$@"; }

wait_pg() {
  for _ in $(seq 1 60); do
    docker exec "$PG_CONTAINER" pg_isready -U libro -d "$DB" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "postgres not ready" >&2; return 1
}

case "${1:-}" in
  build)
    (cd "$SERVER" && npx tsc -p tsconfig.build.json --outDir dist-load)
    ;;
  infra)
    docker run -d --name "$PG_CONTAINER" -p "$PG_PORT:5432" \
      -e POSTGRES_USER=libro -e POSTGRES_PASSWORD=libro -e POSTGRES_DB=libro \
      sae-a-libro/postgres:17-bigm \
      -c shared_buffers=1GB -c effective_cache_size=3GB -c work_mem=16MB -c max_connections=300 \
      -c maintenance_work_mem=512MB -c synchronous_commit=on >/dev/null
    docker run -d --name "$REDIS_CONTAINER" -p "$REDIS_PORT:6379" redis:7.4.7-alpine \
      redis-server --appendonly yes >/dev/null
    # 이미지 초기화 스크립트가 template1·libro에 확장(pg_bigm·citext)을 만든다 → template1에서 libro_load 생성
    for _ in $(seq 1 60); do
      docker exec "$PG_CONTAINER" psql -U libro -d libro -c 'SELECT 1' >/dev/null 2>&1 && break
      sleep 1
    done
    sleep 2
    docker exec "$PG_CONTAINER" createdb -U libro "$DB"
    wait_pg
    (cd "$ROOT/packages/db" && node dist/cli/migrate.js && node dist/cli/seed.js)
    ;;
  seed)
    started=$(date +%s)
    psql_load < "$ROOT/tests/load/prep/bulk-seed.sql"
    echo "bulk seed done in $(( $(date +%s) - started ))s"
    ;;
  start)
    for r in $(roles "${2:-all}"); do
      if alive "$r"; then echo "$r already running ($(pid_of "$r"))"; continue; fi
      role="$r"; extra=()
      if [[ "$r" == collab2 ]]; then
        role=collab
        extra=(env LIBRO_COLLAB_PORT=4404 LIBRO_COLLAB_INTERNAL_PORT=4414)
      fi
      (cd "$SERVER" && exec nohup "${extra[@]}" node dist-load/main.js --role="$role" >>"$RUN/logs/$r.log" 2>&1) &
      echo $! >"$RUN/pids/$r"
      echo "$r started ($(pid_of "$r"))"
    done
    ;;
  stop | kill)
    sig=TERM; [[ "$1" == kill ]] && sig=KILL
    for r in $(roles "${2:-all}") $([[ "${2:-all}" == all ]] && echo collab2); do
      if alive "$r"; then kill -"$sig" "$(pid_of "$r")"; echo "$r $sig"; fi
      rm -f "$RUN/pids/$r"
    done
    ;;
  status)
    for r in $ROLES collab2; do
      if alive "$r"; then echo "$r up ($(pid_of "$r"))"; else echo "$r down"; fi
    done
    for u in 4400/api/v1/readyz 4401/readyz 4402/readyz 4403/readyz; do
      printf '%-22s %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$u" || true)"
    done
    ;;
  up)
    "$0" build
    "$0" infra
    "$0" seed
    "$0" start all
    sleep 3
    "$0" status
    ;;
  down)
    "$0" stop all || true
    docker rm -f "$PG_CONTAINER" "$REDIS_CONTAINER" >/dev/null 2>&1 || true
    rm -rf "$SERVER/dist-load"
    ;;
  env)
    env | grep '^LIBRO_' | sort
    ;;
  *)
    sed -n 2,16p "$0"
    exit 1
    ;;
esac
