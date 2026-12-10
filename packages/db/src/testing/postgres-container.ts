import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { createPool } from '../client.js';

// 통합 테스트용 PostgreSQL 17 + pg_bigm. infra/docker-compose가 만든 이미지(sae-a-libro/postgres:17-bigm)를 쓴다.
// 새 컨테이너·tmpfs라 개발 DB(5433)와 무관하다.
export const POSTGRES_TEST_IMAGE =
  process.env.LIBRO_TEST_PG_IMAGE ?? 'sae-a-libro/postgres:17-bigm';

export async function startPostgres(): Promise<{ container: StartedTestContainer; url: string }> {
  const container = await new GenericContainer(POSTGRES_TEST_IMAGE)
    .withEnvironment({ POSTGRES_USER: 'libro', POSTGRES_PASSWORD: 'libro', POSTGRES_DB: 'libro' })
    .withExposedPorts(5432)
    .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const url = `postgres://libro:libro@${container.getHost()}:${container.getMappedPort(5432)}/libro`;
  return { container, url };
}

export { createPool };
