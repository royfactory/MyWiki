# packages/editor — 편집기 스키마와 확장 (@libro/editor)
- **스키마는 여기 하나**(`src/schema`): 웹 편집기, collab 저장 정화, worker 변환·PDF가 같이 쓴다. 노드·마크를 추가하면 `schemaVersion`을 올리고 문서 마이그레이션을 검토한다
- 코어(React 무관): `schema`, `extensions`(Tiptap 확장 정의), `extract`(텍스트·링크·멘션·첨부·제목), `sanitize`, `convert`(markdown·html·docx HTML), `render-static`(HTML 문자열 — 서버 PDF·내보내기 전용, 이스케이프 필수)
- React(`src/react`): 노드 뷰, 블록 핸들, 슬래시·멘션 메뉴, 선택 툴바. 서버는 import하지 않는다
- 모든 블록 노드는 `blockId`(ULID) 속성. 붙여넣기·복제 시 새 ID, 이동·전환 시 유지
- 링크 href는 http/https/mailto/내부 경로만. 스타일은 `src/styles/doc.css`(06 §5.3)
