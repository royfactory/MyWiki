# tests — E2E·부하
- `e2e/`(Playwright): `timezoneId: 'Asia/Seoul'`, 작업자마다 `--output=<폴더>`(공용 test-results 공유 금지). 두 브라우저 컨텍스트로 공동 편집 확인. 테스트 이름은 요구사항 ID로 시작
- 사용자 화면(5280)과 그 DB를 재시드하지 않는다. E2E는 별도 시드 워크스페이스나 별도 DB를 쓴다
- `load/`: k6(이벤트 WS), Yjs 부하 클라이언트, 장애 스크립트. **부하용 인스턴스(`tests/load/instance.sh`: api 4400·gateway 4401·worker 4402·collab 4403(내부 4413), pg 5435, redis 6382)에서만**. E2E 격리 스택은 `tests/e2e/stack/up.sh`(4300~4303·내부 4313, pg 5434, redis 6381, 웹 5290)
- 전체 회귀는 단계 끝에 한 번, 수정 직후에는 바뀐 부분만
