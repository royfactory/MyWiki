# 세아리브로 Windows 로컬 실행 스크립트 (run.bat 이 호출한다)
#   run.bat            사전 점검 → 필요한 것 설치·구성 → 인프라·DB → 개발 서버 실행 → 브라우저 열기
#   run.bat check      점검만 (아무것도 설치·실행하지 않음)
#   run.bat desktop    start 와 같고, 준비되면 데스크톱 앱(Electron)도 띄운다
#   run.bat stop       docker 인프라 정지 (데이터 유지)
#   run.bat reset      docker 인프라와 로컬 데이터(DB·파일·메일) 삭제 — 확인 후
#   run.bat help
# Windows PowerShell 5.1 호환으로 쓴다(?? · 삼항 · && 금지). 이 파일은 UTF-8 BOM으로 저장한다.

param([string]$Command = 'start')

$ErrorActionPreference = 'Continue'   # 5.1은 네이티브 명령의 stderr를 오류로 바꾸므로 종료 코드로만 판단한다
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root
$Compose = @('compose', '-f', 'infra/docker-compose.yml', '--env-file', '.env')
$LocalDir = Join-Path $Root '.libro-local'
$script:Warnings = @()
$script:Problems = @()

function Say([string]$msg) { Write-Host $msg }
function Step([string]$msg) { Write-Host ''; Write-Host "▶ $msg" -ForegroundColor Cyan }
function Ok([string]$msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Warn([string]$msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow; $script:Warnings += $msg }
function Bad([string]$msg) { Write-Host "  [X] $msg" -ForegroundColor Red; $script:Problems += $msg }
function Fail([string]$msg) { Write-Host ''; Write-Host "[X] $msg" -ForegroundColor Red; exit 1 }
function Has([string]$name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Quiet([string]$cmdline) { cmd /c "$cmdline >nul 2>nul"; return ($LASTEXITCODE -eq 0) }
function Run([string]$what, [string]$file, [string[]]$argv) {
  & $file @argv
  if ($LASTEXITCODE -ne 0) { Fail "$what 실패 (종료 코드 $LASTEXITCODE)" }
}
function RefreshPath {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$m;$u"
}
function Ask([string]$q) {
  $a = Read-Host "  $q [Y/n]"
  return ($a -eq '' -or $a -match '^(y|yes|예|ㅛ)$')
}
function ReadEnvFile([string]$path) {
  $h = @{}
  if (Test-Path $path) {
    foreach ($line in [IO.File]::ReadAllLines($path)) {
      if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$') { $h[$matches[1]] = ($matches[2] -replace '^["'']|["'']$', '') }
    }
  }
  return $h
}
function EnvOr($h, [string]$key, [string]$def) { if ($h.ContainsKey($key) -and $h[$key] -ne '') { return $h[$key] } return $def }

$pkg = Get-Content (Join-Path $Root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$PnpmVersion = ($pkg.packageManager -replace '^pnpm@', '')
$NodeMin = [version]'22.12.0'

function Show-Help {
  Say '세아리브로 Windows 로컬 실행'
  Say '  run.bat            점검 → 설치·구성 → 인프라·DB → 개발 서버 → 브라우저 (Ctrl+C로 서버 종료)'
  Say '  run.bat check      점검만'
  Say '  run.bat desktop    start + 데스크톱 앱(Electron)'
  Say '  run.bat stop       docker 인프라 정지(데이터 유지)'
  Say '  run.bat reset      docker 인프라와 로컬 데이터 삭제(확인 후)'
}

# ── 1. 점검 ───────────────────────────────────────────────
function Check-System {
  Step '시스템'
  $os = [Environment]::OSVersion.Version
  if ($os.Major -lt 10) { Bad "Windows 10 이상이 필요합니다 (현재 $os)" } else { Ok "Windows $os" }
  try {
    $ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
    if ($ram -lt 8) { Warn "메모리 ${ram}GB — 8GB 이상을 권장합니다(Docker + 개발 서버)" } else { Ok "메모리 ${ram}GB" }
  } catch {}
  try {
    $drive = (Get-Item $Root).PSDrive
    $free = [math]::Round($drive.Free / 1GB, 1)
    if ($free -lt 10) { Warn "$($drive.Name): 드라이브 여유 ${free}GB — 10GB 이상 필요합니다(패키지·Docker 이미지·브라우저)" } else { Ok "디스크 여유 ${free}GB" }
  } catch {}
  if ($Root -match 'OneDrive') { Warn "폴더가 OneDrive 안에 있습니다($Root). 동기화가 node_modules를 잠가 설치가 실패할 수 있으니 C:\dev 같은 곳으로 옮기기를 권합니다" }
  if ($Root -match '[^\x00-\x7F]') { Warn "폴더 경로에 한글 등 ASCII 밖 문자가 있습니다($Root). 일부 도구가 실패하면 영문 경로로 옮겨 주세요" }
  if (Has 'git') { Ok 'git' } else { Warn 'git 없음 (실행에는 필요 없지만 업데이트 받기에 필요합니다: winget install Git.Git)' }
}

function Get-NodeVersion {
  if (-not (Has 'node')) { return $null }
  $v = (& node -v) 2>$null
  if ($v -match '^v(\d+\.\d+\.\d+)') { return [version]$matches[1] }
  return $null
}

function Ensure-Node([bool]$install) {
  Step "Node.js (>= $NodeMin)"
  $v = Get-NodeVersion
  if ($v -and $v -ge $NodeMin) { Ok "Node $v"; return }
  if ($v) { Bad "Node $v 는 너무 낮습니다 (필요: $NodeMin 이상)" } else { Bad 'Node.js 가 없습니다' }
  if (-not $install) { return }
  if (-not (Has 'winget')) { Fail 'winget 이 없어 자동 설치할 수 없습니다. https://nodejs.org 에서 LTS(22.12 이상)를 설치한 뒤 다시 실행해 주세요' }
  if (-not (Ask 'winget 으로 Node.js LTS 를 설치할까요?')) { Fail 'Node.js 를 설치한 뒤 다시 실행해 주세요' }
  & winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  RefreshPath
  $v = Get-NodeVersion
  if ($v -and $v -ge $NodeMin) { $script:Problems = @($script:Problems | Where-Object { $_ -notmatch 'Node' }); Ok "Node $v 설치됨" }
  else { Fail '설치는 끝났지만 이 창에서 node 를 찾지 못했습니다. 터미널을 새로 열고 run.bat 을 다시 실행해 주세요' }
}

function Get-PnpmVersion {
  if (-not (Has 'pnpm')) { return $null }
  $v = (& pnpm -v) 2>$null
  if ($v -match '^(\d+\.\d+\.\d+)') { return $matches[1] }
  return $null
}

function Ensure-Pnpm([bool]$install) {
  Step "pnpm $PnpmVersion"
  $v = Get-PnpmVersion
  if ($v -eq $PnpmVersion) { Ok "pnpm $v"; return }
  if ($v) { Warn "pnpm $v 가 있지만 이 저장소는 $PnpmVersion 을 씁니다" } else { Bad 'pnpm 이 없습니다' }
  if (-not $install) { return }
  if (-not (Has 'node')) { Fail 'Node.js 가 먼저 필요합니다' }
  Say "  pnpm $PnpmVersion 을 준비합니다 (corepack → 안 되면 npm 전역 설치)"
  if (Has 'corepack') {
    & corepack enable pnpm 2>$null
    & corepack prepare "pnpm@$PnpmVersion" --activate 2>$null
    RefreshPath
  }
  if ((Get-PnpmVersion) -ne $PnpmVersion) {
    & npm install -g "pnpm@$PnpmVersion"
    RefreshPath
  }
  $v = Get-PnpmVersion
  if ($v -eq $PnpmVersion) { $script:Problems = @($script:Problems | Where-Object { $_ -notmatch 'pnpm' }); Ok "pnpm $v" }
  else { Fail "pnpm $PnpmVersion 을 준비하지 못했습니다. 관리자 PowerShell 에서 'npm install -g pnpm@$PnpmVersion' 을 실행한 뒤 다시 시도해 주세요" }
}

function Start-DockerDesktop {
  $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if (-not (Test-Path $exe)) { return $false }
  Say '  Docker Desktop 을 시작합니다. 엔진이 뜰 때까지 기다립니다(최대 3분)...'
  Start-Process $exe | Out-Null
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    if (Quiet 'docker info') { return $true }
  }
  return $false
}

function Ensure-Docker([bool]$install) {
  Step 'Docker Desktop (Linux 컨테이너, docker compose v2)'
  if (-not (Has 'docker')) {
    Bad 'docker 가 없습니다'
    if (-not $install) { return }
    if ((Has 'winget') -and (Ask 'winget 으로 Docker Desktop 을 설치할까요? (관리자 권한·재부팅이 필요할 수 있습니다)')) {
      & winget install -e --id Docker.DockerDesktop --accept-source-agreements --accept-package-agreements
      Fail 'Docker Desktop 설치를 마쳤습니다. 필요하면 재부팅하고, Docker Desktop 을 한 번 실행해 초기 설정(WSL 2)을 끝낸 뒤 run.bat 을 다시 실행해 주세요'
    }
    Fail 'https://www.docker.com/products/docker-desktop 에서 Docker Desktop 을 설치한 뒤 다시 실행해 주세요'
  }
  if (-not (Quiet 'docker info')) {
    if (-not $install) { Bad 'Docker 엔진이 실행 중이 아닙니다 (Docker Desktop 을 켜 주세요)'; return }
    if (-not (Start-DockerDesktop)) { Fail 'Docker 엔진에 연결하지 못했습니다. Docker Desktop 을 직접 켜고 "Engine running" 이 된 뒤 다시 실행해 주세요' }
  }
  $osType = (& docker info --format '{{.OSType}}') 2>$null
  if ($osType -ne 'linux') { Fail "Docker 가 '$osType' 컨테이너 모드입니다. 트레이 아이콘 → 'Switch to Linux containers' 로 바꿔 주세요" }
  if (-not (Quiet 'docker compose version')) { Fail 'docker compose v2 가 없습니다. Docker Desktop 을 최신으로 업데이트해 주세요' }
  $ver = (& docker version --format '{{.Server.Version}}') 2>$null
  Ok "Docker 엔진 $ver (linux), compose v2"
}

function Ensure-EnvFile([bool]$write) {
  Step '.env (로컬 설정)'
  $envPath = Join-Path $Root '.env'
  $utf8 = New-Object System.Text.UTF8Encoding $false
  if (-not (Test-Path $envPath)) {
    if (-not $write) { Warn '.env 가 없습니다 (start 하면 .env.example 로 만듭니다)'; return }
    $t = [IO.File]::ReadAllText((Join-Path $Root '.env.example'), [Text.Encoding]::UTF8) -replace "`r", ''
    $t = $t -replace '(?m)^LIBRO_PUBLIC_APP_URL=.*$', 'LIBRO_PUBLIC_APP_URL=http://localhost:5273/'
    $t = $t -replace '(?m)^LIBRO_EXTRA_WEB_ORIGINS=.*$', 'LIBRO_EXTRA_WEB_ORIGINS='
    $t = $t -replace '(?m)^# LIBRO_BIND_HOST=127\.0\.0\.1$', 'LIBRO_BIND_HOST=127.0.0.1'
    if ($t -notmatch '(?m)^LIBRO_BIND_HOST=') { $t += "`nLIBRO_BIND_HOST=127.0.0.1`n" }
    [IO.File]::WriteAllText($envPath, $t, $utf8)
    Ok '.env 를 만들었습니다 (.env.example 기반, 주소 localhost:5273, 서버는 127.0.0.1 에만 열림)'
  } else {
    $raw = [IO.File]::ReadAllText($envPath, [Text.Encoding]::UTF8)
    if ($raw.Contains("`r")) {
      if ($write) { [IO.File]::WriteAllText($envPath, ($raw -replace "`r", ''), $utf8); Ok '.env 의 CRLF 줄바꿈을 LF 로 바꿨습니다' }
      else { Warn '.env 에 CRLF 줄바꿈이 있습니다 (start 하면 LF 로 바꿉니다)' }
    } else { Ok '.env 있음 (그대로 사용)' }
    if ($raw -match 'cloudfront\.net') { Warn '.env 에 워크숍 CloudFront 주소가 있습니다. 로컬에서는 LIBRO_PUBLIC_APP_URL=http://localhost:5273/ 로 바꾸는 것을 권합니다' }
  }
}

function Check-Ports {
  Step '포트'
  $e = ReadEnvFile (Join-Path $Root '.env')
  $infraRunning = $false
  $names = (& docker ps --filter 'name=sae-a-libro' --format '{{.Names}}') 2>$null
  if ($names) { $infraRunning = $true }
  $ports = [ordered]@{
    ('web ' + (EnvOr $e 'LIBRO_WEB_PORT' '5273')) = @{ port = [int](EnvOr $e 'LIBRO_WEB_PORT' '5273'); infra = $false }
    ('api ' + (EnvOr $e 'LIBRO_API_PORT' '4200')) = @{ port = [int](EnvOr $e 'LIBRO_API_PORT' '4200'); infra = $false }
    ('gateway ' + (EnvOr $e 'LIBRO_GATEWAY_PORT' '4201')) = @{ port = [int](EnvOr $e 'LIBRO_GATEWAY_PORT' '4201'); infra = $false }
    ('worker ' + (EnvOr $e 'LIBRO_WORKER_PORT' '4202')) = @{ port = [int](EnvOr $e 'LIBRO_WORKER_PORT' '4202'); infra = $false }
    ('collab ' + (EnvOr $e 'LIBRO_COLLAB_PORT' '4203')) = @{ port = [int](EnvOr $e 'LIBRO_COLLAB_PORT' '4203'); infra = $false }
    ('collab-internal ' + (EnvOr $e 'LIBRO_COLLAB_INTERNAL_PORT' '4213')) = @{ port = [int](EnvOr $e 'LIBRO_COLLAB_INTERNAL_PORT' '4213'); infra = $false }
    ('postgres ' + (EnvOr $e 'LIBRO_PG_PORT' '5433')) = @{ port = [int](EnvOr $e 'LIBRO_PG_PORT' '5433'); infra = $true }
    ('redis ' + (EnvOr $e 'LIBRO_REDIS_PORT' '6380')) = @{ port = [int](EnvOr $e 'LIBRO_REDIS_PORT' '6380'); infra = $true }
    ('s3 ' + (EnvOr $e 'LIBRO_S3_PORT' '8433')) = @{ port = [int](EnvOr $e 'LIBRO_S3_PORT' '8433'); infra = $true }
    ('mail-ui ' + (EnvOr $e 'LIBRO_MAIL_UI_PORT' '8026')) = @{ port = [int](EnvOr $e 'LIBRO_MAIL_UI_PORT' '8026'); infra = $true }
    ('oidc ' + (EnvOr $e 'LIBRO_OIDC_PORT' '9180')) = @{ port = [int](EnvOr $e 'LIBRO_OIDC_PORT' '9180'); infra = $true }
  }
  $busy = @()
  foreach ($k in $ports.Keys) {
    $p = $ports[$k]
    if ($p.infra -and $infraRunning) { continue }   # 이미 떠 있는 우리 컨테이너가 쓰는 포트
    $used = Get-NetTCPConnection -State Listen -LocalPort $p.port -ErrorAction SilentlyContinue
    if ($used) {
      $proc = ''
      try { $proc = (Get-Process -Id ($used | Select-Object -First 1).OwningProcess -ErrorAction SilentlyContinue).ProcessName } catch {}
      $busy += "$k (사용 중: $proc)"
    }
  }
  if ($busy.Count -eq 0) { Ok '필요한 포트가 모두 비어 있습니다' }
  else {
    foreach ($b in $busy) { Bad "포트 $b" }
    Say '  → 이전에 띄운 run.bat 창이 남아 있으면 닫거나, .env 의 LIBRO_*_PORT 값을 바꿔 주세요'
  }
}

function Run-Checks([bool]$install) {
  Check-System
  Ensure-Node $install
  Ensure-Pnpm $install
  Ensure-Docker $install
  Ensure-EnvFile $install
  if (Quiet 'docker info') { Check-Ports }
}

# ── 2. 명령 ───────────────────────────────────────────────
switch ($Command.ToLower()) {
  'help' { Show-Help; exit 0 }
  'check' {
    Run-Checks $false
    Write-Host ''
    if ($script:Problems.Count -gt 0) { Write-Host "점검 결과: 문제 $($script:Problems.Count)개 — run.bat 을 실행하면 가능한 것은 자동으로 설치·구성합니다" -ForegroundColor Yellow; exit 1 }
    Write-Host "점검 결과: 문제 없음 (주의 $($script:Warnings.Count)개)" -ForegroundColor Green
    exit 0
  }
  'stop' {
    if (-not (Quiet 'docker info')) { Fail 'Docker 엔진이 실행 중이 아닙니다' }
    Run 'docker 인프라 정지' 'docker' ($Compose + @('down'))
    Ok 'docker 인프라를 멈췄습니다 (데이터는 유지). 개발 서버는 실행 창에서 Ctrl+C 로 끕니다'
    exit 0
  }
  'reset' {
    if (-not (Quiet 'docker info')) { Fail 'Docker 엔진이 실행 중이 아닙니다' }
    Write-Host '로컬 DB·업로드 파일·메일함·Redis 데이터가 모두 지워집니다.' -ForegroundColor Yellow
    $a = Read-Host "계속하려면 'yes' 를 입력하세요"
    if ($a -ne 'yes') { Say '취소했습니다'; exit 0 }
    Run 'docker 인프라·볼륨 삭제' 'docker' ($Compose + @('down', '-v'))
    Ok '지웠습니다. 다음 run.bat 실행 때 DB를 새로 만들고 시드 데이터를 넣습니다'
    exit 0
  }
  { $_ -eq 'start' -or $_ -eq 'desktop' } {
    $withDesktop = ($Command.ToLower() -eq 'desktop')
    Write-Host '세아리브로 로컬 실행 — 사전 점검과 구성' -ForegroundColor White
    Run-Checks $true
    if ($script:Problems.Count -gt 0) { Fail "해결되지 않은 문제가 있습니다: $($script:Problems -join ' / ')" }
    if (-not (Test-Path $LocalDir)) { New-Item -ItemType Directory -Path $LocalDir | Out-Null }

    Step '패키지 설치 (pnpm install — 처음에는 몇 분 걸립니다)'
    Run 'pnpm install' 'pnpm' @('install', '--frozen-lockfile')
    Ok '설치 완료'

    $pwMarker = Join-Path $LocalDir 'playwright-chromium.ok'
    if (-not (Test-Path $pwMarker)) {
      Step 'PDF 내보내기용 Chromium (Playwright, 처음 한 번)'
      & pnpm --filter '@libro/providers' exec playwright install chromium
      if ($LASTEXITCODE -eq 0) { Set-Content -Path $pwMarker -Value (Get-Date -Format o); Ok 'Chromium 준비됨' }
      else { Warn 'Chromium 을 받지 못했습니다. PDF 내보내기만 실패하고 나머지는 동작합니다 (나중에 다시 run.bat 을 실행하면 재시도)' }
    }

    Step 'docker 인프라 (postgres+pg_bigm, redis, S3, 메일, 테스트용 로그인) — 처음에는 이미지 빌드로 몇 분 걸립니다'
    Run 'docker 인프라 시작' 'docker' ($Compose + @('up', '-d', '--wait'))
    Ok '인프라 실행 중'

    Step '빌드 (서버와 공용 패키지)'
    Run '빌드' 'pnpm' @('exec', 'turbo', 'run', 'build', '--filter=@libro/server...', '--output-logs=errors-only')
    Ok '빌드 완료'

    Step 'DB 마이그레이션과 시드 (이미 있으면 건너뜀)'
    Run 'DB 마이그레이션' 'pnpm' @('--filter', '@libro/db', 'migrate')
    Run '시드' 'pnpm' @('--filter', '@libro/db', 'seed')
    Ok 'DB 준비됨'

    $e = ReadEnvFile (Join-Path $Root '.env')
    $webPort = EnvOr $e 'LIBRO_WEB_PORT' '5273'
    $apiPort = EnvOr $e 'LIBRO_API_PORT' '4200'
    $mailPort = EnvOr $e 'LIBRO_MAIL_UI_PORT' '8026'
    $pw = EnvOr $e 'LIBRO_SEED_PASSWORD' 'libro-dev-1234'
    $url = "http://localhost:$webPort/"

    # 서버가 준비되면 브라우저(와 데스크톱 앱)를 연다 — 별도 숨은 창에서 기다린다
    $desk = ''
    if ($withDesktop) { $desk = "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','pnpm --filter @libro/desktop start' -WorkingDirectory '$Root';" }
    $waiter = @"
`$ok=`$false
for(`$i=0;`$i -lt 300;`$i++){
  try{ `$a=Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:$apiPort/api/v1/healthz'; `$w=Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 '$url'; if(`$a.StatusCode -eq 200 -and `$w.StatusCode -eq 200){`$ok=`$true;break} }catch{}
  Start-Sleep -Seconds 2
}
if(`$ok){ Start-Process '$url'; $desk }
"@
    # 여러 줄 스크립트는 공백·따옴표가 깨지지 않게 -EncodedCommand(UTF-16LE base64)로 넘긴다
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($waiter))
    Start-Process -FilePath 'powershell' -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', $enc) -WindowStyle Hidden | Out-Null

    Write-Host ''
    Write-Host '──────────────────────────────────────────────' -ForegroundColor White
    Write-Host " 화면      $url  (준비되면 브라우저가 자동으로 열립니다)" -ForegroundColor White
    Write-Host " 계정      admin@sae-a.test (소유자) · manager@sae-a.test (관리자) · park.minsu@sae-a.test (멤버)"
    Write-Host " 비밀번호  $pw"
    Write-Host " 메일함    http://localhost:$mailPort/  (알림 메일 확인)"
    if ($withDesktop) { Write-Host ' 데스크톱  서버가 준비되면 Electron 창이 함께 뜹니다' }
    Write-Host ' 끄기      이 창에서 Ctrl+C (인프라까지 멈추려면 run.bat stop)'
    Write-Host '──────────────────────────────────────────────' -ForegroundColor White
    if ($script:Warnings.Count -gt 0) { Write-Host " 주의 $($script:Warnings.Count)개는 위 점검 결과를 확인해 주세요" -ForegroundColor Yellow }

    Step '개발 서버 실행 (api 4200 · gateway 4201 · worker 4202 · collab 4203 · web 5273)'
    & pnpm dev
    exit $LASTEXITCODE
  }
  default { Show-Help; exit 1 }
}
