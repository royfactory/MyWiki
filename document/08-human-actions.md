# 사람이 할 일 · 잠정 기본값 · 세아리브로

> 사람이 결정하거나 준비해야 하는 일을 모은다. **기다리지 않고 잠정 기본값으로 진행**하며, 기본값은 코드 `packages/shared/src/defaults/provisional.ts` 한 곳에 모은다(값을 바꾸면 이 문서도 고친다).
> 작성일: 2026-12-10 · 상태: **진행 중 (v0.1)**

---

## 1. 결정이 필요한 일 (잠정 기본값으로 진행 중)

| ID | 결정할 것 | 잠정 기본값 | 바꾸면 영향 | 누가 |
|---|---|---|---|---|
| D-PERM01 | 팀스페이스 소유자가 상속을 끊은 페이지도 볼 수 있는가 | 볼 수 있다(`teamspaceOwnerSeesAll: true`) | 03 §20 규칙 4, `can()` 한 줄 | 정보보안·기획 |
| D-PERM02 | 공개 팀스페이스 비멤버 기본 권한 | `view` | 팀스페이스 생성 기본값 | 기획 |
| D-PERM03 | 팀스페이스 생성 권한 | 모든 멤버 | 워크스페이스 설정 | 관리자 |
| D-PERM04 | 보기 권한자의 페이지 복제 허용 | 허용 — 사본은 새 위치의 상속을 따르고 직접 부여는 복사하지 않는다(`viewerCanDuplicate: true`) | `POST /pages/:id/duplicate` 권한 | 정보보안·기획 |
| D-NOTI01 | 이메일 알림 지연·묶음 | 10분 미확인 후 발송, 30분 묶음 | worker cron 상수 | 기획 |
| D-VRF01 | 검토 주기 기본값 | 6개월 | 워크스페이스 설정 기본값 | 지식관리 담당 |
| D-VER01 | 버전 스냅샷 간격 | 유휴 10분 / 연속 30분 | collab 상수 | 개발(기본값 유지 권장) |
| D-TRASH01 | 휴지통 보관 기간 | 30일 | 워크스페이스 설정 | 관리자 |
| D-VRF02 | "검증 후 수정됨" 기준 | 최상위 블록 30% 이상 변경(제목 제외) | `VERIFY_MODIFIED_RATIO`(server `verification.repo.ts`) | 지식관리 담당 |
| D-VRF03 | 검토 알림 시각·시점 | 매일 09:00 KST 이후, 만료 14일 전·만료일 | `REVIEW_NOTIFY_HOUR_KST`·`VERIFY_DUE_SOON_DAYS` | 지식관리 담당 |
| D-NOTI02 | 알림 보관 | 읽은 알림 90일 후 삭제(안 읽은 것은 유지) | `NOTIFICATION_RETENTION_DAYS`(server `jobs/cron.ts`) | 기획 |
| D-DB01 | 날짜만 있는 DB 날짜 값의 시각 | KST 자정으로 저장, 필터는 사용자 시간대 날짜 | `dateToTs`(server databases/values.ts) | 기획 |
| D-DB02 | CSV 가져오기 | 50MB·업로드 1시간 보관·1만 행 초과는 백그라운드, 첫 줄 = 속성 이름 | `DB_LIMITS`(shared) | 기획 |
| D-IO01 | 가져오기·내보내기 상한 | .md/.zip 50MB, .docx 50MB, Confluence zip 200MB, zip 항목 5,000개·풀린 크기 500MB, 한 번에 페이지 1,000개, 이미지·첨부 하나 25MB(워크스페이스 상한 이하), 내보내기 2,000페이지(PDF 300), 사용자당 동시 3개, 시간당 60회, 결과·원본 24시간 | `IO_LIMITS`(shared `schemas/io.ts`) | 기획·인프라 |
| D-BLK01 | 표 블록 상한 | 열 50 × 행 500, 넘치면 저장 때 잘라냄 | `TABLE_MAX_*`(server collab/mentions.ts)·처리기 | 기획 |
| D-CMT01 | 댓글 남용 제한 | 사람 멘션 20명/댓글, 멘션 알림 50개/10분/행위자, 쓰기 60회/분, 해결 알림 10분에 한 번 | `COMMENT_USER_MENTIONS_MAX`(shared)·`MENTION_NOTIFY_LIMIT`(server notify)·comments 컨트롤러 | 기획 |
| D-PERM05 | 접근 요청 반복 제한 | 같은 사람·페이지 24시간에 1번, 사람당 시간당 30번 | access 서비스 상수 | 정보보안 |
| D-FILE01 | 파일 크기 상한 | 100MB | 워크스페이스 설정 | 관리자·인프라 |
| D-MAIL01 | 이메일 허용 도메인 | `sae-a.com` | `LIBRO_MAIL_ALLOWED_DOMAINS` | IT |
| D-RET01 | 버전 기록·감사 로그 보관 기간 | 무제한 | Phase 2 보관 정책 | 정보보안·법무 |
| D-ADM01 | 관리자의 비공개 팀스페이스 내용 열람 허용 | 자기를 멤버로 추가해야 열람, 감사 로그(`POST /admin/teamspaces/:id/join-as-admin` → `teamspace.admin_joined`) | `PROVISIONAL.adminMustJoinClosedTeamspace` | 정보보안 |
| D-ADM02 | 관리자 화면 남용 제한·감사 CSV 상한 | 관리 쓰기 120회/분, 감사 CSV 10회/시간·최대 5만 행, 로고 10회/시간 | admin 컨트롤러 상수·`AUDIT_EXPORT_MAX`(shared) | 정보보안 |
| D-AUTH01 | SSO 첫 로그인 자동 가입 범위 | 게스트(B2B) 거부, 허용 그룹 없음(제한 없음) → **Entra 앱 "사용자 할당 필요"를 켜서** 할당된 사람만 로그인하게 한다. 그룹으로 제한하려면 그룹 객체 ID를 `LIBRO_AUTH_OIDC_ALLOWED_GROUPS`에(앱 등록의 `groups` 클레임 필요) | `PROVISIONAL.oidcBlockGuests`·`oidcAllowedGroups`, `LIBRO_AUTH_OIDC_BLOCK_GUESTS`·`LIBRO_AUTH_OIDC_ALLOWED_GROUPS` | IT·정보보안 |
| D-SEC01 | 쓰기 경로 공통 한도 | 공유 60/분, 템플릿 쓰기 30·적용 60, 버전 복원 20, 휴지통 60, 검증 60, 그룹 60, DB 셀 600·스키마 120·query 600, CSV 가져오기 20/시간·내보내기 60/시간 | `WRITE_LIMITS`(server rate-limit.ts) | 정보보안 |
| D-DESK01 | 데스크톱 앱 배포 대상 | Windows·macOS 모두 | 패키징 | IT |
| D-NAME01 | 제품 이름 | ✅ 세아리브로(2026-12-10 확정) | — | — |
| D-SRCH01 | 검색 엔진을 외부(OpenSearch 등)로 바꾸는 기준 | PostgreSQL + pg_bigm 유지. 실제 문서로 다시 재서 흔한 단어 조합 검색이 동시 부하에서 p95 1초를 넘으면 전환(안정화 측정: 초당 5건까지 목표 안, 동시 8 닫힌 부하는 초과 — 09 §11.2) | `SearchProvider` 구현 추가 + `LIBRO_SEARCH_DRIVER` | 인프라·기획 |
| D-OPS01 | 공동 편집 저장 주기 | 2초 디바운스, 계속 편집해도 최대 2초(02 §4 "2초 이내 손실"). 문서가 매우 크고 저장이 무거우면 늘릴 수 있지만 손실 구간도 같이 늘어난다 | `TIMINGS.collabStoreMaxDebounceMs`(shared) | 개발(기본값 유지 권장) |

## 2. 준비가 필요한 일 (연결 전까지 로컬 대체재)

| ID | 준비할 것 | 지금 쓰는 대체재 | 필요한 시점 | 누가 |
|---|---|---|---|---|
| T1 | **Microsoft Entra ID 앱 등록**(OIDC 클라이언트 ID·시크릿, 리디렉션 URI `https://<운영 주소>/api/v1/auth/oidc/callback`, `oid`·`tid`·`email`·`name` 클레임, 테넌트 ID → `LIBRO_AUTH_OIDC_TENANT_ID`). 세아위브와 같은 테넌트. 계정 식별은 `entra_oid` 기준이고 이메일은 처음 연결에만 쓴다 | 시드 더미 계정 + mock-oauth2 | 베타 전 | IT(Entra 관리자) ※ 개발 mock-oauth2(9180)는 로그인 폼이 뜬다: username(= sub) + claims 칸에 `{"email":"admin@sae-a.test","name":"김세아"}`처럼 email을 넣어야 한다(없으면 `sso_error=failed`). 폼 없이 쓰려면 compose에 `JSON_CONFIG` 추가(컨테이너 재생성은 사용자 확인 후). 통합 테스트는 자체 컨테이너로 확인 |
| T2 | Entra 그룹 → 세아리브로 그룹 동기화 범위(부서 그룹 목록, Graph 권한 `GroupMember.Read.All`) | 시드 부서 그룹 4개 | Phase 2 | IT |
| T3 | **회사 심볼·워드마크 원본 SVG/AI** (세아위브 D7과 같은 요청) | 코드로 그린 임시 심볼 (PDF 머리글도 임시 심볼 + "SAE-A Libro" 글자, server `modules/io/pdf-document.ts`) | 데스크톱 배포 빌드 전 | 브랜드 담당 |
| T4 | 운영 S3(또는 사내 스토리지) 버킷·키 | SeaweedFS (8433) | 베타 전 | 인프라 |
| T3b | **워크스페이스 로고 사용 규칙 확인**(06 §0.3): 관리자가 올린 로고를 사이드바 상단 24px 타일(회사 심볼 자리)·로그인 화면 48px(워드마크 위)에 쓰는 것이 CI 규정에 맞는지, 워드마크와 함께 보이는 배치를 허용하는지 | 잠정: 로고가 있으면 사이드바는 심볼 대신 로고 타일, 로그인은 로고 + 워드마크 함께 | 베타 전 | 브랜드 담당 |
| T5 | 사내 SMTP 릴레이 주소·발신 주소(`no-reply@…`) | Mailpit (1026/8026) | 베타 전 | IT |
| T6 | 운영 환경(사내 클라우드/온프레미스), 도메인·TLS 인증서. 리버스 프록시 구성에 맞춰 `LIBRO_TRUST_PROXY`(홉 수 또는 프록시 IP·CIDR)를 반드시 지정 — 운영에서 미설정이면 기동 시 경고 로그(IP Rate limit·감사 로그 IP가 프록시 IP로 묶인다). 지표 수집기(Prometheus 등)·알림 받을 곳·`LIBRO_METRICS_TOKEN`, 알림 임계값 확정(잠정값 09 §4.3) | 로컬 docker | 베타 전 | 인프라 |
| T7 | 운영 Postgres 17 + `pg_bigm` 확장 설치 가능 여부 | 직접 빌드한 이미지 | 베타 전 | DBA |
| T8 | 데스크톱 코드 서명 인증서(Windows Authenticode, Apple Developer ID·공증 계정 — 인증서 CN이 `electron-builder.yml`의 `publisherName` "Sae-A Trading Co., Ltd."(가정)과 같아야 함), 업데이트 배포 서버 https 주소(`LIBRO_DESKTOP_UPDATE_FEED`) | 서명 없는 개발 빌드, 로컬 피드 | 데스크톱 배포 전 | IT |
| T9 | **이관용 샘플 문서**: 실제 Word(.docx) 10개, Confluence 스페이스 HTML 내보내기 1개 | 직접 만든 샘플 | 가져오기 품질 확인 시 | 각 부서 |
| T10 | 파일럿 팀(30~50명) 선정, 베타 일정 | — | 12주차 | 기획 |
| T11 | GitHub 원격 저장소 (세아위브는 `royfactory/Teamwork`) | 로컬 git 없음 | 첫 커밋 요청 시 | 사용자 |
| T12 | 부하 측정용 분리 머신(부하 발생기와 서버 분리). 안정화 측정(09 §11)은 같은 4코어 VM의 별도 인스턴스(`tests/load/instance.sh`)라 참고용 | 같은 VM, 별도 인스턴스 | 운영 판단 전 | 인프라 |
| T16 | **마이그레이션 0009 적용 점검 시간**: 검색 색인 5개를 다시 만든다. 부하 DB(30만 페이지)에서 14분, 그동안 `search_docs`·`pages` 쓰기(공동 편집 저장 포함) 대기 → 운영 데이터가 쌓인 뒤라면 점검 시간에 적용 | 개발·QA DB는 데이터가 작아 바로 적용 | 운영 첫 배포·업그레이드 전 | DBA·인프라 |

| T13 | 설치 파일에 넣을 운영 웹 origin·base path(`LIBRO_WEB_ORIGIN`, `LIBRO_DESKTOP_BASE_PATH`), SSO 로그인 origin(`LIBRO_DESKTOP_AUTH_ORIGINS`) | 개발 주소 | 데스크톱 배포 전 | IT |
| T14 | Windows·macOS 실기 확인(OS 알림, 독·작업 표시줄 뱃지, 딥링크 등록, 서명·자동 업데이트). 지금은 Linux arm64 xvfb에서만 확인 | — | 데스크톱 배포 전 | IT·QA |
| T15 | **PDF 렌더 Chromium 샌드박스**: 운영 worker 컨테이너가 user namespace(또는 seccomp 프로필 `chrome.json`)를 허용하도록 설정. 안 되면 비밀값(DB·S3 키) 없는 별도 렌더 컨테이너로 분리 후 `LIBRO_PDF_SANDBOX=false` | 개발 VM은 샌드박스를 못 써서 `false`(기본: 운영 true·개발 false) | 베타 전 | 인프라 |

## 3. 사용자가 확인할 것
- 화면: `https://<cloudfront 주소>/code/ports/5280/` (기반 단계 이후). 시드 계정과 비밀번호는 `.env`의 `LIBRO_SEED_PASSWORD`
- 설계서 PDF: `document/pdf/세아리브로-설계서.pdf`
- 푸시: Claude 셸에서는 git 인증이 안 된다 → VS Code 터미널에서 `git push`

## 4. 변경 이력
| 날짜 | 변경 |
|---|---|
| 2026-12-10 | 처음 작성(설계 1~7단계에서 나온 결정·준비 항목) |
| 2026-12-10 | M1 보안 검토: D-PERM04(복제 정책) 추가, T1에 `tid`·테넌트 ID·`entra_oid` 식별, T6에 `LIBRO_TRUST_PROXY` |
| 2026-12-10 | ADM·AUTH-02 서버: D-ADM01 코드 위치, D-ADM02(관리 남용 제한) 추가, T1에 mock-oauth2 로그인 폼 email 클레임 안내 |
| 2026-12-10 | M3·M4·ADM 보안 검토: D-AUTH01(SSO 자동 가입 범위), D-SEC01(쓰기 한도) 추가 |
| 2026-12-10 | M5 보안 검토: T15(PDF 샌드박스) 추가 |
| 2026-12-10 | 관리·M5 디자인 검토: T3b(워크스페이스 로고 사용 규칙 확인) 추가 |
| 2026-12-10 | 안정화(부하·장애): D-SRCH01(검색 엔진 전환 기준), D-OPS01(저장 주기 최대 2초), T16(0009 점검 시간) 추가, T12에 측정 환경 |
| 2026-12-10 | 안정화(지표): T6에 지표 수집기·알림 받을 곳·`LIBRO_METRICS_TOKEN`·알림 임계값(09 §4.3 잠정값) |
