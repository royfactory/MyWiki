# _reference — 참고 자료 (읽기 전용)

MyWiki를 시작하기 전에 Teamwork(세아위브)에서 가져온 자료다. **그대로 쓰지 말고 MyWiki에 맞게 새로 쓴다.** 프로젝트 구조가 잡히면 이 폴더는 지워도 된다.

| 경로 | 내용 | 어떻게 쓰나 |
|---|---|---|
| `LESSONS.md` | 사용자 선호, 단계 순서, 서브에이전트 운영, 사고 사례, VM 환경 | **가장 먼저 읽는다** |
| `teamwork/document/00~09` | 세아위브 설계서 원본 | 문서 구성·깊이·형식의 본보기. 06(세아상역 CI 브랜드)은 사내용이면 브랜드 부분을 재사용 |
| `teamwork/claude-md/*.CLAUDE.md` | 루트·폴더별 CLAUDE.md | MyWiki의 CLAUDE.md를 쓸 때 규칙 형식 참고 |
| `teamwork/claude/agents/*.md` | 서브에이전트 7종 정의 | 역할·도구·금지 사항 형식 참고. 경로와 도메인은 MyWiki에 맞게 고친다 |
| `teamwork/claude/skills/*` | implement-requirement, doc-sync, doc-audit, doc-pdf, add-api-endpoint 등 | 거의 그대로 옮길 수 있는 것: doc-sync, doc-audit, doc-pdf, implement-requirement. 나머지는 도메인에 맞게 |
| `teamwork/tools/docs-pdf` | 설계서 PDF 생성 도구(node_modules 제외) | `tools/docs-pdf`로 옮기고 제목·파일명만 바꾼 뒤 `pnpm install` |

이미 MyWiki용으로 고쳐 `.claude/`에 넣어 둔 것:
- 에이전트: backend-engineer, frontend-engineer, qa-engineer, security-reviewer, design-reviewer, doc-steward
- 스킬: doc-sync, doc-audit, doc-pdf, implement-requirement, 일지

아직 옮기지 않은 것(스택이 정해진 뒤 본보기로 새로 쓴다): desktop-engineer, add-api-endpoint, add-realtime-event, db-migration, ui-component, dev-env
