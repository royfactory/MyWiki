// Nest DI 토큰. 생성자 주입은 항상 @Inject(토큰 또는 클래스)로 명시한다 (Vitest는 데코레이터 메타데이터를 만들지 않는다)
export const CONFIG = Symbol('CONFIG');
export const CONNECTIONS = Symbol('CONNECTIONS');
export const DB = Symbol('DB');
export const VERSION = Symbol('VERSION');
export const LOGGER = Symbol('LOGGER');
/** @libro/providers */
export const STORAGE = Symbol('STORAGE');
export const SEARCH = Symbol('SEARCH');
export const DIRECTORY = Symbol('DIRECTORY');
export const PASSWORD_AUTH = Symbol('PASSWORD_AUTH');
export const SIGNER = Symbol('SIGNER');
/** 본문 정화·파생 추출기 (collab과 API가 같은 것을 쓴다) */
export const PROCESSOR = Symbol('PROCESSOR');
//# sourceMappingURL=tokens.js.map