# tests/load — 부하·장애 시험 (NFR-01~06, RT-08·09)

> 부하 발생기(k6·Node 클라이언트)와 서버(api·gateway·worker·collab·postgres·redis)가 **같은 4코어 VM**에서 돈다. 수치는 **참고용**이다.
> 운영 판단은 분리된 부하 발생기·서버로 다시 잰다(08 T12). 결과 표는 `document/02-mvp-scope.md` §4.1, 해석은 `document/09-operations.md` §11.

**부하용 인스턴스에서만** 돌린다. 사용자 개발 서버(4200대·5280)·개발 DB(5433)·QA 스택(4300대·5290·5434·6381)과 겹치지 않는다.

| 구성 | 값 |
|---|---|
| api · gateway · worker · collab | 4400 · 4401 · 4402 · 4403 (내부 명령 4413) |
| collab 두 번째 인스턴스 (RT-08 시험) | 4404 (내부 4414) — `instance.sh start collab2` |
| postgres | 컨테이너 `sae-a-libro-load-pg`, 5435, DB `libro_load` (이미지 `sae-a-libro/postgres:17-bigm`) |
| redis | 컨테이너 `sae-a-libro-load-redis`, 6382 (AOF) |
| 스토리지 | 개발 SeaweedFS(8433)의 별도 버킷 `libro-load` (파일 시험은 하지 않는다) |
| 빌드 | `apps/server/dist-load` (개발 `tsc --watch`가 쓰는 `dist`와 분리) |
| 실행 기록 | `/tmp/libro-load/{logs,pids,data,results}` |

## 파일

| 파일 | 하는 일 |
|---|---|
| `instance.sh` | `up`(build·infra·seed·start) / `down`(정지 + load 컨테이너 2개·dist-load 삭제) / `start·stop·kill <역할>` / `status` |
| `prep/bulk-seed.sql` | 사용자 5,000(`load0001`~`load5000@sae-a.test`, 비밀번호 `libro-load-1234`), 공개 팀스페이스 `LT-01`~`LT-20`(멤버 250명씩: 번호 ≡ n (mod 20)), 페이지 302,000(팀스페이스마다 루트 100 × 하위 10 × 손자 14, 깊이 0~2)·`page_documents`·`search_docs`. SQL `generate_series`로 약 4분 |
| `prep/fixtures.mjs` | API로: 블록 300개 페이지(NFR-01), CSV 가져오기로 행 5,000 DB(NFR-05), 연결 시험 페이지 200개 목록(NFR-03) → `/tmp/libro-load/data/fixtures.json` |
| `prep/k6-tokens.mjs` | `load0001..N` 로그인 → `/tmp/libro-load/data/k6-tokens.json` (access 15분) |
| `lib/common.mjs` | 공용: 로그인(사용자마다 다른 `X-Forwarded-For`), 공동 편집 문서 열기(Node Hocuspocus provider, 재연결마다 새 티켓), 표식 문단(`M\|client\|seq\|ms`), 백분위 |
| `nfr02-collab-edit.mjs` | NFR-02 30명 한 페이지 동시 편집: 반영 지연, 수렴(글·상태 벡터 동일), 유실 0, DB에서 다시 열기 |
| `nfr03-collab.mjs` | NFR-03 공동 편집 연결 2,000(페이지 200 × 10) 유지 + 페이지마다 5초에 한 번 편집 + LT-02에 2초마다 페이지 생성(k6 이벤트 측정용) |
| `ws-events.js` | NFR-03 이벤트 WS 1,000 (k6): 연결·`ready`까지 시간, `page.created` 수신 지연 |
| `nfr-api.mjs` | NFR-01 페이지 열기(REST + 공동 편집 동기화), NFR-04 빠른·전체 검색, NFR-05 DB 표 첫 쪽·정렬·필터·스크롤. `CONC=`(닫힌 부하) 또는 `RATE=`(초당 요청, 열린 부하), `ONLY=nfr04` |
| `chaos/chaos-edit.mjs` | 장애 중 편집 클라이언트(끊긴 동안에도 편집, 재연결, 끝나고 DB에서 다시 열어 유실 확인). `URLS=a,b`면 끊길 때 다음 주소로(로드 밸런서 흉내), `API_WRITES=1`이면 `Idempotency-Key`로 페이지 생성 |
| `chaos/run-case.sh <case>` | 장애 한 건: 편집 시작 10초 뒤 장애 → 복구 → 결과·DB 확인 |

## 실행

```bash
export PATH=~/.local/bin:$PATH
tests/load/instance.sh up                       # 처음 한 번 (빌드 → 컨테이너 → 마이그레이션·기본 시드 → 대량 시드 → 역할 4개)
node tests/load/prep/fixtures.mjs               # 측정용 페이지·DB

node tests/load/nfr02-collab-edit.mjs           # CLIENTS=30 PROCS=6 DURATION_S=60 INTERVAL_MS=500
node tests/load/nfr-api.mjs N=100 CONC=8        # 또는 RATE=5 N=150, ONLY=nfr04
# NFR-03: 공동 편집 2,000을 연 뒤 k6 1,000
node tests/load/prep/k6-tokens.mjs 1000
node tests/load/nfr03-collab.mjs HOLD_S=240 &   # "holding" 출력 뒤
chmod 777 /tmp/libro-load/results               # k6 컨테이너(uid 12345)가 요약을 쓴다
docker run --rm --network host -v $PWD/tests/load:/scripts -v /tmp/libro-load/data:/data \
  -v /tmp/libro-load/results:/out -e VUS=1000 -e RAMP_S=60 -e HOLD_S=120 grafana/k6:latest run /scripts/ws-events.js

# 장애 (하나씩)
tests/load/chaos/run-case.sh collab-kill         # collab-term · redis-stop · api-kill · worker-kill · db-restart · collab2-kill

tests/load/instance.sh down                     # 끝나면 (load 컨테이너만 지운다)
```

### 측정 방법
- **공동 편집 지연**: 보내는 클라이언트가 표식 문단에 `performance.timeOrigin + now()`를 넣고, 받는 클라이언트가 Yjs `observe`에서 받은 시각과 뺀다(같은 머신 시계). 서버 중계 + Redis 확장 + 받는 쪽 적용이 모두 들어간다. 30개를 한 프로세스에 모으면 **측정 쪽** 이벤트 루프가 밀려 p95가 900ms로 부풀었다(서버 CPU 프로파일은 75% 유휴) → 자식 프로세스 6개로 나눈다(`clientEventLoopP99Ms`로 확인).
- **수렴·유실**: 모든 클라이언트가 보낸 표식 전부를 가졌는가, 글(XmlFragment 직렬화)·상태 벡터 해시가 모두 같은가, 모두 닫고 4초 뒤 새 연결(DB에서 읽음)에 표식이 전부 있는가.
- **이벤트 지연**: 드라이버가 제목 `LT|<Date.now()>` 페이지를 만들고 k6 소켓이 `page.created`를 받은 시각과 뺀다. REST 처리 + 커밋 + PUBLISH + Gateway 권한 필터(받는 사람마다 `pageRole`) + 전송.

### 부하 인스턴스에서만 바꾼 설정
- `LIBRO_TRUST_PROXY=1`: 로그인 IP 한도(30회/분)를 사용자마다 다른 `X-Forwarded-For`로 나눈다. **한도 값은 바꾸지 않았다.**
- `LIBRO_MAIL_DRIVER=memory`, `LIBRO_LOG_LEVEL=warn`, `LIBRO_S3_BUCKET=libro-load`, 비밀값은 부하 전용 값.
- 대량 시드 본문은 업무 용어 70개 조합이라 **모든 2글자 조합이 매우 흔하다**(검색 최악 조건). 페이지 본문 Y.Doc은 비어 있고(`\x0000`) `content_json`·`search_docs`에만 글이 있다. 측정용 페이지는 API로 만든다.
