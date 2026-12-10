# packages/providers — 외부 의존성 어댑터 (@libro/providers)
인터페이스와 구현: Storage(S3/SeaweedFS), Mail(SMTP/Mailpit), Auth(dev 비밀번호, OIDC/Entra·Mock), Directory(시드/Graph), Search(Postgres pg_bigm), Convert(mammoth·Playwright). 환경변수로 구현을 고른다. 비즈니스 로직은 인터페이스 토큰만 쓴다. 메일은 허용 도메인(`LIBRO_MAIL_ALLOWED_DOMAINS`)만.
