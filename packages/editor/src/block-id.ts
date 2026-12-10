import { ulid } from 'ulid';

/** 블록 ID: ULID 26자 (04 §5.1) */
export const newBlockId = (): string => ulid();

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const isBlockId = (v: unknown): v is string => typeof v === 'string' && ULID_RE.test(v);
