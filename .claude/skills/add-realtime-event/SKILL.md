---
name: add-realtime-event
description: 세아리브로 이벤트 WebSocket 이벤트(04 §10.3)를 추가하거나, 공동 편집(collab) 상태 메시지·내부 명령(04 §6.4)을 추가할 때 사용한다.
---

# 실시간 이벤트 · 공동 편집 메시지 추가

## A. 이벤트 WS
1. `packages/shared/src/events/<리소스>.ts`에 `type`과 `data` Zod, `EventUnion`에 추가
2. 받는 사람 규칙(audience): `pageIds`(볼 수 있는 사람), `userIds`(본인 전용), `subscribedPages`(페이지 구독자) 중 하나를 `events/audience.ts`에 등록 — 미등록이면 테스트 실패
3. 서버: 서비스에서 `events.emit({type, pageIds|userIds, data})`. 커밋 전 발행 금지
4. Gateway는 audience로 거른다. 볼 수 없는 페이지 제목이 data에 들어가지 않게 한다
5. 웹: `src/realtime/handlers/<리소스>.ts`에서 Query 캐시 갱신. 자기 요청의 `seq`면 중복 반영하지 않는다
6. 테스트: 커밋 후 발행, 비권한 연결 미수신, 재연결 후 커서 재전송

## B. 공동 편집
- 상태 메시지(`perm`, `doc.too_large`, `restored`)는 `packages/shared/src/collab.ts`에 정의하고 Hocuspocus stateless 메시지로 보낸다
- 내부 명령(`replace_content`, `append_blocks`, `remove_blocks`)은 `apps/server/src/collab/commands.ts`. 한 Y 트랜잭션, origin = actorId, 즉시 저장
- 테스트(`test/collab`): 두 클라이언트 수렴, 읽기 전용 업데이트 거부, 권한 변경 5초 내 반영, 서버 재시작 후 복구
