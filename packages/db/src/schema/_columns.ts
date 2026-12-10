import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';
import { uuidv7 } from 'uuidv7';

// 05 §1 공통 규칙: PK는 UUIDv7(애플리케이션 생성), 시각은 timestamptz(UTC).
// 제약·인덱스의 진실은 migrations/*.sql 이다. 여기는 쿼리용 타입 정의.

export const citext = customType<{ data: string }>({ dataType: () => 'citext' });
export const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength),
  fromDriver: (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
});

export const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());
export const tstz = () => timestamp({ withTimezone: true });
export const createdAt = () => tstz().notNull().defaultNow();
export const updatedAt = () => tstz().notNull().defaultNow();
