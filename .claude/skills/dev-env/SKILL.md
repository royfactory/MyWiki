---
name: dev-env
description: 세아리브로 로컬 개발 환경(docker 인프라, DB 마이그레이션·시드, 개발 서버, 프록시 화면 5280)을 띄우고 확인할 때 사용한다. "로컬에서 띄워줘", "개발 서버 실행", "화면 확인" 요청에 쓴다.
---

# 로컬 개발 환경
```bash
export PATH=~/.local/bin:$PATH
node -v && pnpm -v && docker info >/dev/null && echo docker-ok
test -f .env || cp .env.example .env
pnpm install
pnpm infra:up                       # sae-a-libro-* 컨테이너, healthy까지 대기
pnpm db:migrate && pnpm db:seed     # 이미 시드됐으면 건너뛴다(중복 안전)
```
## 개발 서버
- `pnpm dev`를 **백그라운드**로 띄우고 헬스를 고정 timeout으로 확인한다(`pgrep -f` 루프 금지):
  `curl -sf localhost:4200/api/v1/healthz`, `curl -sf localhost:4201/healthz`, `curl -sf localhost:4203/healthz`
- 사용자 화면: `pnpm proxied` → 5280. 주소 `https://<cloudfront>/code/ports/5280/`. 코드를 바꾸면 `pnpm proxied:build`만 다시(서버는 그대로)
- 이미 떠 있는 개발 서버·5280은 재시작하지 않는다. 확인용으로 따로 띄울 땐 다른 포트
## 문제
- 포트 충돌: `.env`의 `LIBRO_*_PORT`. 세아위브 포트(1025, 4000~4002, 5173, 5180, 5432, 6379, 8025, 8333, 8888, 9080)는 쓰지 않는다
- 데이터를 지우는 명령(`infra:reset`, `db:seed --reset`)은 사용자에게 먼저 묻는다
