# 사람이 할 일 · 잠정 기본값 · 세아리브로

> 이 장에서 알 수 있는 것: 사람이 결정하거나 준비해야 하는 일, 그동안 쓰는 잠정 기본값과 그 값이 있는 코드 위치, 이미 끝난 항목.
> **기다리지 않고 잠정 기본값으로 진행**한다. §1의 잠정 기본값은 모두 `packages/shared/src/defaults/provisional.ts`(`PROVISIONAL`, 주석에 08 ID) 한 곳에 있고, 기존 상수(`WRITE_LIMITS`·`DB_LIMITS`·`IO_LIMITS`·`TIMINGS` 등)는 이 값을 가리킨다. 값을 바꾸면 이 문서도 고친다.
> 작성일: 2026-12-10 · 상태: **진행 중 (v0.3) · 구현 쪽 할 일 없음**
> ID는 코드 주석(`08 T3`, `D-AUTH01` 등)이 가리키므로 바꾸지 않는다. 2026-12-10 점검에서 T3b를 T17로 바꿨다(코드 참조 없음).

---

## 가장 먼저 할 일 5개

MVP 구현과 검증은 끝났다(03 인수 조건 269/276, 00 §1). 사내 베타(12주차)까지 남은 일은 사람이 할 일이다.

| 순서 | 할 일 | 누가 | 언제 | 관련 ID |
|---|---|---|---|---|
| 1 | **이번 결과 커밋·푸시.** 마지막 커밋 `e65382e` 뒤의 변경(점검 시점 232개 항목)은 아직 이 VM에만 있다. Claude에 커밋을 요청한 뒤 VS Code 터미널에서 `git push`(원격 `royfactory/MyWiki`) | 사용자 | **지금** | T18 |
| 2 | **Entra ID 앱 등록**(클라이언트 ID·시크릿·리디렉션 URI·테넌트 ID)과 "사용자 할당 필요" 켜기 | IT(Entra 관리자) | 베타 2주 전 | T1, D-AUTH01 |
| 3 | **운영 환경 준비**: 서버·도메인·TLS, Postgres 17 + `pg_bigm`, S3, SMTP. 운영 HTTPS가 생기면 확인 불가로 남은 보안 항목 2줄(쿠키 `Secure`·HSTS)을 확인 | 인프라·DBA·IT | 베타 2주 전 | T6, T7, T4, T5, T20 |
| 4 | **정보보안 결정 묶음 확인**: 팀스페이스 소유자의 제한 페이지 열람, 관리자 비공개 팀스페이스 열람 방식, 보기 권한자 복제, 이메일 허용 도메인 | 정보보안 | 베타 전 | D-PERM01, D-ADM01, D-PERM04, D-MAIL01 |
| 5 | **파일럿 팀(30~50명)·베타 일정**과 이관용 샘플 문서(Word 10개, Confluence 1개). 데스크톱도 함께 배포하면 서명 인증서·Windows·macOS 실기 확인(T8·T14) | 기획·각 부서·IT | 11주차 | T10, T9, T8, T14 |

---

## 1. 결정이 필요한 일 (잠정 기본값으로 진행 중)

### 1.1 권한 · 보안
| ID | 결정할 것 | 잠정 기본값 | 코드 위치 · 바꾸면 영향 | 누가 | 언제 |
|---|---|---|---|---|---|
| D-PERM01 | 팀스페이스 소유자가 상속을 끊은 페이지도 볼 수 있는가 | 볼 수 있다 | `PROVISIONAL.teamspaceOwnerSeesAll`, 03 §20 규칙 4, `can()` 한 줄 | 정보보안·기획 | 베타 전 |
| D-PERM02 | 공개 팀스페이스 비멤버 기본 권한 | `view` | `PROVISIONAL.openTeamspaceNonmemberRole`, 팀스페이스 생성 기본값 | 기획 | 베타 전 |
| D-PERM03 | 팀스페이스 생성 권한 | 모든 멤버 | `PROVISIONAL.teamspaceCreation` | 관리자 | 베타 전 |
| D-PERM04 | 보기 권한자의 페이지 복제 허용 | 허용. 사본은 새 위치의 상속을 따르고 직접 부여는 복사하지 않는다 | `PROVISIONAL.viewerCanDuplicate`, `POST /pages/:id/duplicate` | 정보보안·기획 | 베타 전 |
| D-PERM05 | 접근 요청 반복 제한 | 같은 사람·페이지 24시간에 1번, 사람당 시간당 30번 | `PROVISIONAL.accessRequestRepeatHours`·`rateLimits['access-request']` | 정보보안 | 베타 전 |
| D-ADM01 | 관리자의 비공개 팀스페이스 내용 열람 | 자기를 멤버로 추가해야 열람, 감사 로그(`POST /admin/teamspaces/:id/join-as-admin` → `teamspace.admin_joined`) | `PROVISIONAL.adminMustJoinClosedTeamspace` | 정보보안 | 베타 전 |
| D-ADM02 | 관리자 화면 남용 제한·감사 CSV 상한 | 관리 쓰기 120회/분, 감사 CSV 10회/시간·최대 5만 행, 로고 10회/시간 | `PROVISIONAL.rateLimits['admin-write'·'audit-export'·'logo']`·`auditExportMax`(shared `AUDIT_EXPORT_MAX`가 가리킴) | 정보보안 | 베타 전 |
| D-AUTH01 | SSO 첫 로그인 자동 가입 범위 | 게스트(B2B) 거부, 허용 그룹 없음 → **Entra 앱 "사용자 할당 필요"로** 할당된 사람만 로그인. 그룹으로 제한하려면 그룹 객체 ID를 `LIBRO_AUTH_OIDC_ALLOWED_GROUPS`에(`groups` 클레임 필요) | `PROVISIONAL.oidcBlockGuests`·`oidcAllowedGroups`, 같은 이름의 환경변수 | IT·정보보안 | Entra 등록 때(T1) |
| D-SEC01 | 쓰기 경로 공통 한도 | 공유 60/분, 템플릿 쓰기 30·적용 60, 버전 복원 20, 휴지통 60, 검증 60, 그룹 60, 개인 설정 120, DB 셀 600·스키마 120·query 600·행 추가 300, CSV 올리기·가져오기 20/시간·내보내기 60/시간 | `PROVISIONAL.rateLimits`(server `WRITE_LIMITS`가 가리킴, `@WriteLimit`·`limitWrite`) | 정보보안 | 베타 전 |
| D-MAIL01 | 이메일 허용 도메인 | `sae-a.com` | `PROVISIONAL.mailAllowedDomains`, `LIBRO_MAIL_ALLOWED_DOMAINS` | IT | 베타 전 |
| D-RET01 | 버전 기록·감사 로그 보관 기간 | 무제한 | `PROVISIONAL.versionRetentionDays`·`auditRetentionDays` | 정보보안·법무 | Phase 2 보관 정책 전 |

### 1.2 기능 · 운영 값
| ID | 결정할 것 | 잠정 기본값 | 코드 위치 · 바꾸면 영향 | 누가 | 언제 |
|---|---|---|---|---|---|
| D-NOTI01 | 이메일 알림 지연·묶음 | 10분 미확인 후 발송, 30분 묶음 | `PROVISIONAL.emailDelayMinutes`·`emailBatchMinutes` | 기획 | 베타 전 |
| D-NOTI02 | 알림 보관 | 읽은 알림 90일 후 삭제(안 읽은 것은 유지) | `PROVISIONAL.notificationRetentionDays` | 기획 | 베타 전 |
| D-VRF01 | 검토 주기 기본값 | 6개월 | `PROVISIONAL.reviewMonths` | 지식관리 담당 | 베타 전 |
| D-VRF02 | "검증 후 수정됨" 기준 | 최상위 블록 30% 이상 변경(제목 제외) | `PROVISIONAL.verifyModifiedRatio` | 지식관리 담당 | 베타 전 |
| D-VRF03 | 검토 알림 시각·시점 | 매일 09:00 KST 이후, 만료 14일 전·만료일 | `PROVISIONAL.reviewNotifyHourKst`·`verifyDueSoonDays` | 지식관리 담당 | 베타 전 |
| D-VER01 | 버전 스냅샷 간격 | 유휴 10분 / 연속 30분 | `PROVISIONAL.versionIdleMinutes`·`versionIntervalMinutes` | 개발(유지 권장) | 필요할 때 |
| D-TRASH01 | 휴지통 보관 기간 | 30일 | `PROVISIONAL.trashDays`, 워크스페이스 설정 | 관리자 | 베타 전 |
| D-FILE01 | 파일 크기 상한 | 100MB | `PROVISIONAL.maxFileMb`, 워크스페이스 설정 | 관리자·인프라 | 베타 전 |
| D-DB01 | 날짜만 있는 DB 날짜 값의 시각 | KST 자정으로 저장, 필터는 사용자 시간대 날짜 | `PROVISIONAL.dbDateOnlyOffset`(`+09:00`, server `dateToTs`가 씀) | 기획 | 베타 전 |
| D-DB02 | CSV 가져오기 | 50MB·업로드 1시간 보관·1만 행 초과는 백그라운드, 첫 줄 = 속성 이름 | `PROVISIONAL.csv`(shared `DB_LIMITS.csv*`가 가리킴) | 기획 | 베타 전 |
| D-IO01 | 가져오기·내보내기 상한 | .md/.zip·.docx 50MB, Confluence zip 200MB, zip 항목 5,000개·풀린 크기 200MB, 한 번에 페이지 1,000개, 이미지·첨부 하나 25MB, 내보내기 2,000페이지(PDF 300), 사용자당 동시 3개, 시간당 60회, 결과·원본 24시간 | `PROVISIONAL.io`(shared `IO_LIMITS`가 가리킴) | 기획·인프라 | 베타 전 |
| D-BLK01 | 표 블록 상한 | 열 50 × 행 500, 넘치면 저장 때 잘라냄 | `PROVISIONAL.tableMaxRows`·`tableMaxCols` | 기획 | 베타 전 |
| D-CMT01 | 댓글 남용 제한 | 사람 멘션 20명/댓글, 멘션 알림 50개/10분/행위자, 작성 30회/분·수정·삭제·해결 60회/분, 해결 알림 10분에 한 번 | `PROVISIONAL.commentUserMentionsMax`·`mentionNotifyLimit`·`mentionNotifyWindowSec`·`resolveNotifySec`·`rateLimits.comment`·`rateLimits['comment-write']` | 기획 | 베타 전 |
| D-SRCH01 | 검색 엔진을 외부(OpenSearch 등)로 바꾸는 기준 | PostgreSQL + `pg_bigm` 유지. 실제 문서로 다시 재서 흔한 단어 조합이 동시 부하에서 p95 1초를 넘으면 전환(안정화 측정: 초당 5건까지 목표 안, 동시 8은 초과 — 09 §11.2) | `SearchProvider` 구현 추가 + `LIBRO_SEARCH_DRIVER` | 인프라·기획 | 파일럿 2주 측정 후 |
| D-OPS01 | 공동 편집 저장 주기 | 2초 디바운스, 계속 편집해도 최대 2초(02 §4 "2초 이내 손실") | `PROVISIONAL.collabStoreDebounceMs`·`collabStoreMaxDebounceMs`(shared `TIMINGS`가 가리킴) | 개발(유지 권장) | 필요할 때 |
| D-DESK01 | 데스크톱 앱 배포 대상 | Windows·macOS 모두 | `PROVISIONAL.desktopTargets`, 패키징 | IT | 데스크톱 배포 전 |

## 2. 준비가 필요한 일 (연결 전까지 로컬 대체재)

### 2.1 베타 전에 필요한 것
| ID | 준비할 것 | 지금 쓰는 대체재 | 누가 |
|---|---|---|---|
| T1 | **Microsoft Entra ID 앱 등록**: 클라이언트 ID·시크릿, 리디렉션 URI `https://<운영 주소>/api/v1/auth/oidc/callback`, `oid`·`tid`·`email`·`name` 클레임, 테넌트 ID(`LIBRO_AUTH_OIDC_TENANT_ID`). 세아위브와 같은 테넌트. 계정 식별은 `entra_oid`, 이메일은 처음 연결에만 쓴다 | 시드 더미 계정 + mock-oauth2(9180). 개발 mock은 로그인 폼에서 username(= sub)과 claims `{"email":"admin@sae-a.test","name":"김세아"}`를 넣어야 한다(없으면 `sso_error=failed`) | IT(Entra 관리자) |
| T4 | 운영 S3(또는 사내 스토리지) 버킷·키 | SeaweedFS(8433) | 인프라 |
| T5 | 사내 SMTP 릴레이 주소·발신 주소(`no-reply@…`) | Mailpit(1026/8026) | IT |
| T6 | **운영 환경**: 사내 클라우드/온프레미스, 도메인·TLS. 앱 주소 `LIBRO_PUBLIC_APP_URL`(운영에서 비우면 기동 거부), 리버스 프록시에 맞춘 `LIBRO_TRUST_PROXY`(미설정이면 경고 — IP 한도·감사 로그 IP가 프록시 IP로 묶인다), 지표 수집기·알림 받을 곳·`LIBRO_METRICS_TOKEN`, 알림 임계값(잠정값 09 §4.3) | 로컬 docker | 인프라 |
| T7 | 운영 Postgres 17 + `pg_bigm` 확장 설치 가능 여부 | 직접 빌드한 이미지 | DBA |
| T15 | **PDF 렌더 Chromium 샌드박스**: 운영 worker 컨테이너가 user namespace(또는 seccomp `chrome.json`)를 허용. 안 되면 비밀값 없는 별도 렌더 컨테이너로 나누고 `LIBRO_PDF_SANDBOX=false` | 개발 VM은 `false`(기본: 운영 true·개발 false) | 인프라 |
| T16 | **마이그레이션 0009 적용 점검 시간**: 검색 색인 5개를 다시 만든다. 30만 페이지에서 14분, 그동안 `search_docs`·`pages` 쓰기(공동 편집 저장 포함) 대기 → 데이터가 쌓인 뒤라면 점검 시간에 | 개발·QA DB는 작아서 바로 적용 | DBA·인프라 |
| T17 | **워크스페이스 로고 사용 규칙 확인**(06 §0.3, 옛 T3b): 관리자가 올린 로고를 사이드바 24px 타일·로그인 48px(워드마크 위)에 쓰는 것이 CI 규정에 맞는지 | 로고가 있으면 사이드바는 심볼 대신 로고, 로그인은 로고 + 워드마크 | 브랜드 담당 |
| T9 | **이관용 샘플 문서**: 실제 Word(.docx) 10개, Confluence 스페이스 HTML 내보내기 1개 | 직접 만든 샘플 | 각 부서 |
| T10 | 파일럿 팀(30~50명) 선정, 베타 일정 | — | 기획 |
| T19 | **선택 글꼴 라이선스 확인**(06 §3.1·D5): 웹에 직접 호스팅한 D2Coding(NAVER, OFL 1.1 — 원본 저장소 LICENSE.md 동봉)·마루 부리(NAVER, 네이버 글꼴모음 안내상 OFL 1.1 — 글꼴 파일 자체에는 라이선스 문구가 없어 안내 기준으로 OFL.md 작성). woff2는 npm `@kfonts/d2coding@0.2.0`·`@kfonts/maruburi@0.1.0`(재배포본)에서 가져왔다. 공식 배포본으로 바꿀지, 사내 배포에 문제없는지 확인. PDF 내보내기도 같은 파일을 내장한다(서버 의존 `@kfonts/d2coding`·`@kfonts/maruburi`, 같은 버전 — 코드·고정폭 페이지는 D2Coding, 명조 페이지는 마루 부리, 쓰는 문서에만) | `apps/web/public/fonts/{d2coding,maruburi}` (400·700), 서버 `apps/server/src/modules/io/pdf-document.ts` | 법무·개발 |
| T12 | 부하 측정용 분리 머신(부하 발생기와 서버 분리). 안정화 측정(09 §11)은 같은 4코어 VM이라 참고용 | 같은 VM의 별도 인스턴스(`tests/load/instance.sh`) | 인프라 |

### 2.2 데스크톱 배포 전에 필요한 것
| ID | 준비할 것 | 지금 쓰는 대체재 | 누가 |
|---|---|---|---|
| T3 | **회사 심볼·워드마크 원본 SVG/AI**(세아위브 D7과 같은 요청) | 코드로 그린 임시 심볼(PDF 머리글도 임시 심볼 + "SAE-A Libro", server `modules/io/pdf-document.ts`) | 브랜드 담당 |
| T8 | 코드 서명 인증서(Windows Authenticode, Apple Developer ID·공증 계정 — CN이 `electron-builder.yml`의 `publisherName` "Sae-A Trading Co., Ltd."(가정)과 같아야 함), 업데이트 배포 서버 https 주소(`LIBRO_DESKTOP_UPDATE_FEED`) | 서명 없는 개발 빌드, 로컬 피드 | IT |
| T13 | 설치 파일에 넣을 운영 웹 origin·base path(`LIBRO_WEB_ORIGIN`, `LIBRO_DESKTOP_BASE_PATH`), SSO 로그인 origin(`LIBRO_DESKTOP_AUTH_ORIGINS`) | 개발 주소 | IT |
| T14 | Windows·macOS 실기 확인(OS 알림, 독·작업 표시줄 뱃지, 딥링크, 서명·자동 업데이트) | Linux arm64 xvfb에서만 확인 | IT·QA |

### 2.3 사용자 · Phase 2
| ID | 준비할 것 | 지금 쓰는 대체재 | 누가 | 언제 |
|---|---|---|---|---|
| T18 | 이번 결과(구현·QA 1~7차·문서) 커밋·푸시. 커밋은 사용자가 요청할 때만, 푸시는 VS Code 터미널 | 마지막 커밋 `e65382e`(M2~M5·관리·데스크톱·안정화 스냅샷) | 사용자 | 지금 |
| T2 | Entra 그룹 → 세아리브로 그룹 동기화 범위(부서 그룹 목록, Graph `GroupMember.Read.All`) | 시드 부서 그룹 4개 | IT | Phase 2 |

### 2.4 이 환경에서 확인할 수 없는 인수 조건 (03의 ⏸ 7줄)
테스트로 확인할 수 있는 줄은 모두 통과했다. 아래 7줄은 이 VM(Linux arm64, http, 같은 VM 부하)에서 확인할 수 없어 사람이 운영·실기 환경에서 확인한다. 확인되면 QA가 03 체크를 바꾼다.

| 03 요구사항 | 확인할 것 | 필요한 환경 | 연결 ID | 누가 |
|---|---|---|---|---|
| SRCH-02 | 검색 p95 1초(페이지 30만 개) | 부하 발생기를 분리한 측정 환경, 실제 문서 | T12, D-SRCH01 | 인프라·QA |
| VER-04 | 휴지통 30일 경과 후 시스템 영구 삭제 | 실제 30일이 지나는 운영(또는 베타) 환경 | T20 | 관리자·QA |
| DESK-01 | Windows·macOS 앱이 웹 앱을 로드, 창 크기·위치 기억 | Windows·macOS 실기 | T14 | IT·QA |
| DESK-03 | `saealibro://` 딥링크 OS 등록, 웹 링크를 앱에서 열기 | Windows·macOS 설치본 | T14, T13 | IT·QA |
| DESK-04 | 업데이트 피드 확인·재시작 안내·서명 확인 | 서명된 빌드 + https 업데이트 피드 | T8, T14 | IT·QA |
| ADM-05 | HTTPS/WSS, 쿠키 `Secure` | 운영 HTTPS 주소 | T6, T20 | 인프라·QA |
| ADM-05 | HSTS(CSP·nosniff·frame-ancestors는 통과) | 운영 HTTPS 주소 | T6, T20 | 인프라·QA |

| ID | 준비할 것 | 지금 쓰는 대체재 | 누가 | 언제 |
|---|---|---|---|---|
| T20 | **운영 환경 확인 묶음**: 운영 HTTPS에서 쿠키 `Secure`·HSTS·WSS 업그레이드 확인, 베타 시작 30일 뒤 휴지통 자동 영구 삭제 확인 | e2e 스택(http, `LIBRO_COOKIE_SECURE=false`), cron 단위 테스트 | 인프라·QA | 운영 주소 개통 직후 · 베타 30일 뒤 |

## 3. 끝난 항목
| ID | 내용 | 결과 | 날짜 |
|---|---|---|---|
| D-NAME01 | 제품 이름 | ✅ **세아리브로 (Sae-A Libro)** 확정, 코드 접두사 `libro`(06 §11) | 2026-12-10 |
| — | 사이드바 색 | ✅ 딥 블루(세아위브와 같은 계열) 확정 | 2026-12-10 |
| — | MVP 범위·플랫폼·기간 | ✅ 사용자 확인(02 §1) | 2026-12-10 |
| T11 | GitHub 원격 저장소 | ✅ `https://github.com/royfactory/MyWiki.git`, 커밋 3개(`first commit` → 스냅샷 2개) | 2026-12-10 |

## 4. 사용자가 확인할 것
- 화면: `https://d1pudha88n2har.cloudfront.net/code/ports/5280/` — 시드 계정 `admin@sae-a.test`(소유자)·`manager@sae-a.test`(관리자) 등 12명, 비밀번호는 `.env`의 `LIBRO_SEED_PASSWORD`
- 설계서 PDF: `document/pdf/세아리브로-설계서.pdf`
- 푸시: Claude 셸에서는 git 인증이 안 된다 → VS Code 터미널에서 `git push`

## 5. 변경 이력
| 날짜 | 변경 |
|---|---|
| 2026-12-10 | 처음 작성(설계 1~7단계에서 나온 결정·준비 항목) |
| 2026-12-10 | M1 보안 검토: D-PERM04(복제 정책) 추가, T1에 `tid`·테넌트 ID·`entra_oid` 식별, T6에 `LIBRO_TRUST_PROXY` |
| 2026-12-10 | ADM·AUTH-02 서버: D-ADM01 코드 위치, D-ADM02(관리 남용 제한), T1에 mock-oauth2 로그인 폼 안내 |
| 2026-12-10 | M3·M4·ADM 보안 검토: D-AUTH01(SSO 자동 가입 범위), D-SEC01(쓰기 한도) |
| 2026-12-10 | M5 보안 검토: T15(PDF 샌드박스) · 관리·M5 디자인 검토: 로고 사용 규칙 확인(지금 T17) |
| 2026-12-10 | 안정화(부하·장애): D-SRCH01, D-OPS01(저장 주기 최대 2초), T16(0009 점검 시간), T12에 측정 환경. 안정화(지표): T6에 지표 수집기·`LIBRO_METRICS_TOKEN`·임계값 |
| 2026-12-10 | QA 2차 서버 수정: T6에 `LIBRO_PUBLIC_APP_URL`(운영 필수) |
| 2026-12-10 | 문서 점검: "가장 먼저 할 일 5개" 추가, 결정을 권한·보안/기능·운영으로, 준비를 필요한 시점별로 나눔, "언제" 칸 채움, 끝난 항목(D-NAME01) 분리, T3b → T17, D-SEC01에 개인 설정 120/분 추가, 표가 끊겨 있던 T13~T15를 같은 표로, T11(원격 저장소) 완료 처리, T18(구현분 커밋·푸시) 추가 |
| 2026-12-10 | 잠정 기본값 정리(CLAUDE.md 규칙 11): §1 코드 위치를 모두 `PROVISIONAL`로. D-IO01 풀린 크기를 코드 값 200MB로 바로잡음(문서 500MB는 오기), D-SEC01에 DB 행 추가 300/분, D-CMT01에 작성 30/분 추가(이미 코드에 있던 값) |
| 2026-12-10 | T19: PDF 선택 글꼴(D2Coding·마루 부리) 내장 완료 — "PDF 내장 미완" 삭제 |
| 2026-12-10 | 최종 점검: "가장 먼저 할 일 5개"를 최종 상태로(1번 = 이번 결과 커밋·푸시), §2.4 추가 — 03 확인 불가 7줄을 T6·T8·T12·T13·T14와 새 T20(운영 환경 확인 묶음)에 연결 |
