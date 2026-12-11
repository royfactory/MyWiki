# 세아리브로 (Sae-A Libro)

세아상역 사내 문서·위키 도구. 블록 편집기, 페이지 트리, 실시간 공동 편집, 기본 데이터베이스, 권한 상속, 검색, 버전 기록, 가져오기·내보내기(Markdown·Word·Confluence·PDF)를 웹과 데스크톱(Electron)에서 쓴다.
설계서는 `document/`(PDF: `document/pdf/세아리브로-설계서.pdf`), 작업 규칙은 `CLAUDE.md`를 본다.

## Windows에서 로컬로 실행하기

저장소 폴더에서 **`run.bat`** 을 더블클릭하거나 터미널에서 실행한다.

```bat
run.bat            :: 점검 → 필요한 것 설치·구성 → 인프라·DB → 개발 서버 → 브라우저
run.bat check      :: 점검만 (아무것도 설치·실행하지 않음)
run.bat desktop    :: start + 데스크톱 앱(Electron)도 띄움
run.bat stop       :: docker 인프라 정지 (데이터 유지)
run.bat reset      :: docker 인프라와 로컬 데이터 삭제 (yes 입력 확인)
```

`run.bat`이 하는 일 (`scripts/windows/run.ps1`):

1. **점검**: Windows 10 이상, 메모리(8GB 권장), 디스크 여유(10GB), 폴더 위치(OneDrive·한글 경로 주의), Node.js 22.12 이상, pnpm(`package.json`의 `packageManager` 버전), Docker Desktop(엔진 실행 중·Linux 컨테이너·compose v2), 필요한 포트가 비었는지
2. **자동 구성**:
   - Node.js가 없으면 winget으로 LTS 설치를 제안한다
   - pnpm은 corepack으로 준비하고, 안 되면 npm 전역으로 설치한다
   - Docker Desktop이 꺼져 있으면 켜고 엔진을 기다린다. 없으면 winget 설치를 제안한다
   - `.env`가 없으면 `.env.example`로 만든다(주소 `http://localhost:5273/`, 서버는 `127.0.0.1`에만 열어 방화벽 확인 창이 뜨지 않게)
3. **설치·준비**: `pnpm install`, PDF 내보내기용 Chromium(처음 한 번), docker 인프라(postgres+pg_bigm 이미지는 처음에 빌드), 서버 빌드, DB 마이그레이션·시드(이미 있으면 건너뜀)
4. **실행**: `pnpm dev`(api 4200 · gateway 4201 · worker 4202 · collab 4203 · web 5273). 준비되면 브라우저가 열린다. **Ctrl+C**로 끈다

| 항목 | 값 |
|---|---|
| 화면 | http://localhost:5273/ |
| 계정 | `admin@sae-a.test`(소유자), `manager@sae-a.test`(관리자), `park.minsu@sae-a.test` 등(멤버) |
| 비밀번호 | `.env`의 `LIBRO_SEED_PASSWORD` (기본 `libro-dev-1234`) |
| 메일함 | http://localhost:8026/ (알림 메일 확인, Mailpit) |
| 테스트용 Microsoft 로그인 | http://localhost:9180/ (mock-oauth2 — 로그인 화면에서 claims에 `email`을 넣는다) |

**처음 실행**은 패키지 설치와 Docker 이미지 빌드로 10분 안팎 걸린다. 인터넷 연결(npm, Docker Hub, GitHub)이 필요하다.

### 직접 설치하려면
- [Node.js LTS](https://nodejs.org) 22.12 이상
- [Docker Desktop](https://www.docker.com/products/docker-desktop) (WSL 2 백엔드, Linux 컨테이너)
- (선택) Git — 업데이트 받기용

### 문제가 생기면
- **포트 사용 중**: 이전 `run.bat` 창이 남아 있으면 닫는다. 아니면 `.env`의 `LIBRO_*_PORT` 값을 바꾼다
- **Docker 연결 실패**: Docker Desktop이 "Engine running"이 될 때까지 기다린 뒤 다시 실행한다
- **설치가 파일 잠금으로 실패**: 폴더를 OneDrive 밖(예: `C:\dev\MyWiki`)으로 옮긴다
- **데이터를 처음부터**: `run.bat reset` 뒤 `run.bat`

> 통합 테스트(`test:integration`)와 E2E 스택(`tests/e2e/stack/*.sh`)은 bash 스크립트라 Windows에서는 WSL 2나 Git Bash에서 돌린다. `run.bat`의 실행 경로에는 쓰이지 않는다.

## Linux·macOS

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate && pnpm db:seed
pnpm dev    # http://localhost:5273/
```
