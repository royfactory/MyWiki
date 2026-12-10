---
name: ui-component
description: 세아리브로 디자인 시스템 컴포넌트(packages/ui)나 편집기 블록·노드 뷰(packages/editor)를 추가하거나 바꿀 때 사용한다. 06 토큰·규격, 접근성, i18n, 테스트.
---

# UI 컴포넌트 · 편집기 블록 추가

## 컴포넌트 (packages/ui)
- 06 §5 규격(크기·모서리·상태)을 따르고 시맨틱 토큰 클래스만 쓴다
- Radix 기본 요소 위에 만든다. 키보드·포커스 링·ARIA를 확인한다
- 문구는 props로 받는다(i18n은 앱에서)
- 새 토큰이 필요하면 06 §2에 먼저 넣고 `tools/contrast`로 대비 검사

## 편집기 블록 (packages/editor)
1. 노드 정의 `src/schema/nodes/<블록>.ts`: `blockId` 속성 필수, `parseHTML`/`renderHTML`, 허용 자식
2. 정화 규칙(`sanitize`)과 추출기(`extract`)에 반영, 정적 렌더러(`render-static`)와 Markdown 변환(`convert`)
3. 슬래시 메뉴 항목(이름 ko/en, 별칭, 아이콘), 마크다운 단축 입력, 블록 전환 대상
4. React 노드 뷰가 필요하면 `src/react/node-views/`
5. 스타일 `src/styles/doc.css`(06 §5.3), 인쇄 스타일(06 §8)
6. 스키마가 바뀌면 `schemaVersion` 올림
7. 테스트: 스키마 왕복(JSON → Y.Doc → JSON), 정화, Markdown 왕복, 컴포넌트 테스트(키보드)
