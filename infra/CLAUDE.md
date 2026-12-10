# infra — 로컬 개발 인프라
- `docker-compose.yml`, 프로젝트 이름 `sae-a-libro`, 컨테이너 `sae-a-libro-*`. 세아위브(`sae-a-weave-*`, 5432·6379·8333 …)와 겹치지 않는 포트(07 §4)
- postgres 이미지 `sae-a-libro/postgres:17-bigm`(pg_bigm 빌드), redis, SeaweedFS S3, Mailpit, mock-oauth2
- `pnpm infra:reset`(볼륨 삭제)은 사용자에게 먼저 묻는다. 부하 테스트용 인스턴스는 `docker-compose.load.yml`(5434, 6381)
