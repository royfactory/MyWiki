// 테스트 전용 타입 보강: ws 타입 패키지를 추가하지 않고, sharp는 apps/server에서 빌려 쓴다
declare module 'ws';
declare module 'sharp';
