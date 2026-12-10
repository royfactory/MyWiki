import type { MentionSuggestResponse } from '@libro/shared';
import { createContext, useContext, type ReactNode } from 'react';
import type { InlineAnchorValue } from './plugins/comments.js';
import { createTranslate, type EditorLang, type Translate } from './messages.js';

/** 업로드 결과 (FILE-01). 웹이 presign PUT → complete 후 돌려준다 */
export interface UploadedFile {
  fileId: string;
  name: string;
  size: number;
  mime: string;
  width?: number | null;
  height?: number | null;
}

export interface PageRefInfo {
  title: string;
  /** 이모지 아이콘 */
  emoji: string | null;
  /** PAGE-02 업로드 이미지 아이콘 (서명 URL은 resolveFileUrl로) */
  iconFileId?: string | null;
  /** 볼 수 없거나 없는 페이지 */
  missing: boolean;
  trashed?: boolean;
}

/**
 * 편집기가 웹에 기대는 것들. 편집기 패키지는 API·라우터·UI 라이브러리를 모른다(07 §2) —
 * 웹이 이 객체로 연결한다.
 */
export interface EditorServices {
  lang: EditorLang;
  pageId: string;
  /** 서명 URL (FILE-03). 만료되면 다시 부른다 */
  resolveFileUrl: (
    fileId: string,
    variant?: 'original' | 'thumb400' | 'thumb1200',
  ) => Promise<string>;
  uploadFile: (
    file: File,
    onProgress: (ratio: number) => void,
    signal: AbortSignal,
  ) => Promise<UploadedFile>;
  /** 하위 페이지 블록(/하위 페이지): 새 페이지를 만들고 id를 돌려준다 */
  createSubpage?: () => Promise<string | null>;
  /** DB-01 전체 페이지 DB(/데이터베이스): 이 페이지 아래에 새 DB 페이지를 만들고 id를 돌려준다 (pageRef subpage로 넣는다) */
  createDatabasePage?: () => Promise<string | null>;
  /** DB-01 인라인 DB(/표, /보드): POST /databases {inlineIn} → databaseView 노드로 넣는다 */
  createInlineDatabase?: (
    view: 'table' | 'board',
  ) => Promise<{ databaseId: string; viewId: string | null } | null>;
  /**
   * DB-01 인라인 DB 블록 본문 (06 §5.6 보기를 본문 폭 안에). 편집기 패키지는 API를 모르므로 웹이 그린다.
   * 노드 정의·노드 뷰 틀(선택·끌기·키보드)은 편집기 몫
   */
  renderDatabase?: (props: {
    databaseId: string;
    viewId: string | null;
    editable: boolean;
    onViewChange: (viewId: string) => void;
  }) => ReactNode;
  /** pageRef·페이지 멘션 표시용. 웹의 캐시를 쓰는 훅 */
  usePageInfo: (pageId: string | null) => PageRefInfo | undefined;
  /** 앱 안 이동 (/p/<id>) */
  navigate: (path: string) => void;
  /** 페이지 주소(href) — base path 포함 (UX-08) */
  pageHref: (pageId: string) => string;
  /** 블록 링크(…/p/<pageId>#b-<blockId>) 전체 URL */
  blockLinkUrl: (blockId: string) => string;
  /** 붙여넣은 URL이 이 앱의 페이지 주소면 pageId */
  internalPageId: (url: string) => string | null;
  /** 안내 토스트 */
  notify: (message: string, tone?: 'default' | 'danger') => void;
  /** LINK-01 볼 수 없는 사람을 멘션했다 → 안내 + "공유하기"(PERM-02) */
  onMentionCannotView?: (user: { id: string; name: string }) => void;
  /** LINK-01~03 멘션 자동완성 (GET /mentions/suggest) */
  suggestMentions?: (q: string, signal: AbortSignal) => Promise<MentionSuggestResponse>;
  /** CMT-01 댓글 시작 (인라인: 선택 범위 위치, 블록: blockId). 웹이 작성창을 연다 */
  onComment?: (
    target: { kind: 'inline'; anchor: InlineAnchorValue } | { kind: 'block'; blockId: string },
  ) => void;
  /** 하이라이트를 눌렀을 때 스레드 열기 */
  onOpenThread?: (threadId: string) => void;
  /** 이미지 크게 보기 (라이트박스, FILE-02) */
  openImage?: (fileId: string, alt: string) => void;
  /**
   * BLK-06 블록 핸들로 끌기 시작(blockIds: 끄는 최상위 블록들)·끝(null). 웹이 사이드바의 다른 페이지에 놓으면
   * 서버로 옮긴다(POST /pages/:id/blocks/move-to)
   */
  onBlocksDrag?: (blockIds: string[] | null) => void;
  /** 사이드바 다른 페이지로 블록 옮기기 등 웹 동작이 쓰는 현재 사용자 */
  userId?: string;
}

interface Ctx extends EditorServices {
  t: Translate;
}

const ServicesContext = createContext<Ctx | null>(null);

export function EditorServicesProvider({
  services,
  children,
}: {
  services: EditorServices;
  children: ReactNode;
}) {
  return (
    <ServicesContext.Provider value={{ ...services, t: createTranslate(services.lang) }}>
      {children}
    </ServicesContext.Provider>
  );
}

/** 제공자 밖(댓글 편집기 팝업 등)에서도 쓸 수 있게: 없으면 null */
export const useMaybeEditorServices = (): Ctx | null => useContext(ServicesContext);

export function useEditorServices(): Ctx {
  const c = useContext(ServicesContext);
  if (!c) throw new Error('EditorServicesProvider 안에서 씁니다');
  return c;
}
