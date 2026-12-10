# 세아리브로 E2E 격리 스택 환경변수 (사용자 개발 스택 4200~4203·5280·5433·6380과 분리)
# up.sh / down.sh / Playwright가 공유한다. 값만 두고 부수효과는 없다.
export LIBRO_E2E_ROOT="${LIBRO_E2E_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
export LIBRO_E2E_STATE="${LIBRO_E2E_STATE:-/tmp/libro-e2e-stack}"   # pid·로그
export LIBRO_E2E_WEB_DIR="${LIBRO_E2E_WEB_DIR:-/tmp/libro-e2e-web}"  # 웹 빌드(dist-proxied)·프록시 스크립트 사본
export LIBRO_E2E_PG_CONTAINER=sae-a-libro-e2e-pg
export LIBRO_E2E_REDIS_CONTAINER=sae-a-libro-e2e-redis
export LIBRO_E2E_PG_PORT=5434
export LIBRO_E2E_REDIS_PORT=6381

export NODE_ENV=development
export LIBRO_LOG_LEVEL="${LIBRO_LOG_LEVEL:-warn}"
export LIBRO_API_PORT=4300
export LIBRO_GATEWAY_PORT=4301
export LIBRO_WORKER_PORT=4302
export LIBRO_COLLAB_PORT=4303
export LIBRO_COLLAB_INTERNAL_PORT=4313
export LIBRO_COLLAB_INTERNAL_URL=http://127.0.0.1:4313
export LIBRO_PROXIED_PORT=5290
export LIBRO_BASE_PATH=/
export LIBRO_PROXIED_BASE_PATH=/code/ports/5290/
export LIBRO_WEB_ORIGIN=http://localhost:5290
export LIBRO_EXTRA_WEB_ORIGINS=http://127.0.0.1:5290
# QA2 N2: 메일 속 앱 링크에 base path까지 들어가게 앱 절대 주소를 준다(NOTI-03)
export LIBRO_PUBLIC_APP_URL=http://localhost:5290/code/ports/5290/
export LIBRO_DATABASE_URL="postgres://libro:libro@localhost:${LIBRO_E2E_PG_PORT}/libro"
export LIBRO_REDIS_URL="redis://localhost:${LIBRO_E2E_REDIS_PORT}"
export LIBRO_INTERNAL_TOKEN=libro-e2e-internal-token-0123456789abcdef
export LIBRO_JWT_SECRET=libro-e2e-jwt-secret-0123456789abcdefghij
export LIBRO_DEV_LOGIN=true
export LIBRO_COOKIE_SECURE=false
export LIBRO_SEED_PASSWORD=libro-dev-1234
export LIBRO_SEARCH_DRIVER=postgres
export LIBRO_STORAGE_DRIVER=s3
# 스토리지는 개발 인프라(SeaweedFS 8433)를 재사용하되 버킷을 분리한다(api가 기동 때 ensureBucket)
export LIBRO_S3_ENDPOINT=http://localhost:8433
export LIBRO_S3_BUCKET=libro-e2e
export LIBRO_S3_ACCESS_KEY=libro-dev
export LIBRO_S3_SECRET_KEY=libro-dev-secret
export LIBRO_S3_REGION=us-east-1
# 메일: 개발 Mailpit(SMTP 1026, API 8026)으로 보내 수신을 확인한다(NOTI-03). 받는 주소로 테스트별 구분
export LIBRO_MAIL_DRIVER=smtp
export LIBRO_SMTP_URL=smtp://localhost:1026
export LIBRO_MAIL_FROM="세아리브로 E2E <no-reply@sae-a.test>"
export LIBRO_E2E_MAILPIT_API=http://localhost:8026/api/v1
export LIBRO_MAIL_ALLOWED_DOMAINS=sae-a.test,sae-a.com
# AUTH-02: 개발 mock-oauth(9180) 재사용
export LIBRO_AUTH_OIDC_ISSUER=http://localhost:9180/default
export LIBRO_AUTH_OIDC_CLIENT_ID=libro-dev
export LIBRO_AUTH_OIDC_CLIENT_SECRET=libro-dev-secret
export LIBRO_AUTH_OIDC_BLOCK_GUESTS=true
export LIBRO_PDF_SANDBOX=false

export LIBRO_E2E_BASE_URL="http://localhost:${LIBRO_PROXIED_PORT}${LIBRO_PROXIED_BASE_PATH}"
