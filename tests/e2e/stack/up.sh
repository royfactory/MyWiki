#!/usr/bin/env bash
# 세아리브로 E2E 격리 스택 올리기.
#   pg(5434) · redis(6381) 컨테이너 → migrate + seed → 서버 4역할(4300~4303, 내부 4313) → 웹 프록시(5290, base /code/ports/5290/)
# 사용: tests/e2e/stack/up.sh [--rebuild-web] [--reseed]
#   --rebuild-web : /tmp/libro-e2e-web/dist-proxied를 다시 빌드
#   --reseed      : pg 컨테이너를 지우고 새로 만들어 시드부터 다시(이 e2e 컨테이너만)
# 사용자 개발 스택(4200~4203, 5280, 5433, 6380)은 건드리지 않는다. pgrep 루프 없이 고정 timeout 헬스 확인만 한다.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
REBUILD_WEB=0; RESEED=0
for a in "$@"; do case "$a" in --rebuild-web) REBUILD_WEB=1;; --reseed) RESEED=1;; esac; done
mkdir -p "$LIBRO_E2E_STATE" "$LIBRO_E2E_WEB_DIR"
log() { echo "[e2e-stack] $*"; }

# 이미 떠 있는 우리 프로세스가 있으면 먼저 내린다(컨테이너는 유지)
"$(dirname "${BASH_SOURCE[0]}")/down.sh" --keep-containers >/dev/null 2>&1 || true

# ── 1) 컨테이너 ──
if [ "$RESEED" = 1 ]; then docker rm -f "$LIBRO_E2E_PG_CONTAINER" >/dev/null 2>&1 || true; fi
FRESH_DB=0
if ! docker ps --format '{{.Names}}' | grep -qx "$LIBRO_E2E_PG_CONTAINER"; then
  docker rm -f "$LIBRO_E2E_PG_CONTAINER" >/dev/null 2>&1 || true
  log "postgres 컨테이너 시작 (:$LIBRO_E2E_PG_PORT, tmpfs)"
  docker run -d --name "$LIBRO_E2E_PG_CONTAINER" \
    -e POSTGRES_USER=libro -e POSTGRES_PASSWORD=libro -e POSTGRES_DB=libro \
    -p "127.0.0.1:${LIBRO_E2E_PG_PORT}:5432" --tmpfs /var/lib/postgresql/data:rw \
    sae-a-libro/postgres:17-bigm >/dev/null
  FRESH_DB=1
fi
if ! docker ps --format '{{.Names}}' | grep -qx "$LIBRO_E2E_REDIS_CONTAINER"; then
  docker rm -f "$LIBRO_E2E_REDIS_CONTAINER" >/dev/null 2>&1 || true
  log "redis 컨테이너 시작 (:$LIBRO_E2E_REDIS_PORT)"
  docker run -d --name "$LIBRO_E2E_REDIS_CONTAINER" -p "127.0.0.1:${LIBRO_E2E_REDIS_PORT}:6379" \
    redis:7.4.7-alpine >/dev/null
fi
ok=0
for _ in $(seq 1 60); do
  # initdb 중 임시 서버가 잠깐 뜨므로 실제 TCP 포트로 확인
  if docker exec "$LIBRO_E2E_PG_CONTAINER" pg_isready -h 127.0.0.1 -U libro -d libro >/dev/null 2>&1 \
     && docker exec "$LIBRO_E2E_REDIS_CONTAINER" redis-cli ping >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || { log "pg/redis가 60초 안에 준비되지 않았습니다"; exit 1; }

# ── 2) migrate + seed ──
cd "$LIBRO_E2E_ROOT/packages/db"
node dist/cli/migrate.js
if [ "$FRESH_DB" = 1 ]; then node dist/cli/seed.js; else log "기존 e2e DB 재사용(시드 생략, --reseed로 새로)"; fi
# 시드가 E2E에서 돌았다는 표시(같은 DB에서 테스트가 반복돼도 이름이 겹치지 않게 테스트는 고유 접미사를 쓴다)

# ── 3) 웹 빌드 (/tmp/libro-e2e-web/dist-proxied, base /code/ports/5290/) ──
if [ "$REBUILD_WEB" = 1 ] || [ ! -f "$LIBRO_E2E_WEB_DIR/dist-proxied/index.html" ]; then
  log "웹 빌드 → $LIBRO_E2E_WEB_DIR/dist-proxied (base $LIBRO_PROXIED_BASE_PATH)"
  cd "$LIBRO_E2E_ROOT/apps/web"
  rm -rf "$LIBRO_E2E_WEB_DIR/dist-proxied.next"
  # env.sh의 NODE_ENV=development(서버용)를 이어받으면 React 개발 모드 번들이 된다 → pnpm proxied:build와 같게 production
  LIBRO_BASE_PATH="$LIBRO_PROXIED_BASE_PATH" NODE_ENV=production pnpm exec vite build --outDir "$LIBRO_E2E_WEB_DIR/dist-proxied.next" --emptyOutDir --logLevel warn
  # pnpm proxied:build와 같게 글자 파일 .br·.gz 미리 압축(serve-proxied.mjs가 Accept-Encoding으로 고른다, NFR-01·05)
  node --input-type=module -e "const {precompress}=await import('$LIBRO_E2E_ROOT/apps/web/scripts/precompress.mjs'); const r=precompress('$LIBRO_E2E_WEB_DIR/dist-proxied.next'); console.log('[e2e-stack] precompress', r.count)"
  rm -rf "$LIBRO_E2E_WEB_DIR/dist-proxied"
  mv "$LIBRO_E2E_WEB_DIR/dist-proxied.next" "$LIBRO_E2E_WEB_DIR/dist-proxied"
fi
# serve-proxied.mjs는 dist 경로를 env로 받지 못한다(../dist-proxied 고정) → 사본을 웹 빌드 옆에 두고 실행한다
mkdir -p "$LIBRO_E2E_WEB_DIR/scripts"
cp "$LIBRO_E2E_ROOT"/apps/web/scripts/{serve-proxied,s3-proxy,security-headers,precompress}.mjs "$LIBRO_E2E_WEB_DIR/scripts/"

# ── 4) 서버 4역할 + 웹 프록시 (백그라운드) ──
cd "$LIBRO_E2E_ROOT/apps/server"
for role in api gateway collab worker; do
  nohup node dist/main.js --role="$role" >"$LIBRO_E2E_STATE/$role.log" 2>&1 &
  echo $! >"$LIBRO_E2E_STATE/$role.pid"
done
cd "$LIBRO_E2E_WEB_DIR"
nohup node scripts/serve-proxied.mjs >"$LIBRO_E2E_STATE/web.log" 2>&1 &
echo $! >"$LIBRO_E2E_STATE/web.pid"

# ── 5) 헬스 (고정 60초) ──
check() { curl -fsS --max-time 2 "$1" >/dev/null 2>&1; }
ok=0
for _ in $(seq 1 60); do
  if check "http://127.0.0.1:$LIBRO_API_PORT/api/v1/readyz" \
     && check "http://127.0.0.1:$LIBRO_GATEWAY_PORT/readyz" \
     && check "http://127.0.0.1:$LIBRO_COLLAB_PORT/readyz" \
     && check "http://127.0.0.1:$LIBRO_WORKER_PORT/readyz" \
     && check "${LIBRO_E2E_BASE_URL}api/v1/healthz" \
     && check "${LIBRO_E2E_BASE_URL}"; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  log "헬스 확인 실패(60초). 로그: $LIBRO_E2E_STATE/*.log"
  tail -n 20 "$LIBRO_E2E_STATE"/*.log || true
  exit 1
fi
log "준비 완료: $LIBRO_E2E_BASE_URL"
