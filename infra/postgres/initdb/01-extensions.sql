-- 개발 DB 초기화. 테스트 DB가 template1에서 확장을 바로 쓰도록 template1에도 만든다.
\connect template1
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_bigm;
\connect libro
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_bigm;
