# infra — 로컬 개발 인프라
- `docker-compose.yml`, 프로젝트 이름 `sae-a-libro`, 컨테이너 `sae-a-libro-*`. 세아위브(`sae-a-weave-*`, 5432·6379·8333 …)와 겹치지 않는 포트(07 §4)
- postgres 이미지 `sae-a-libro/postgres:17-bigm`(pg_bigm 빌드), redis, SeaweedFS S3, Mailpit, mock-oauth2
- `pnpm infra:reset`(볼륨 삭제)은 사용자에게 먼저 묻는다. E2E 격리 스택은 `tests/e2e/stack/up.sh`(pg 5434, redis 6381), 부하 인스턴스는 `tests/load/instance.sh`(pg 5435, redis 6382) — 둘 다 자기 컨테이너만 만들고 지운다
