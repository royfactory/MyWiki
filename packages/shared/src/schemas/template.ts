import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { CreatePageResponse, PageIcon, PageLocationFields } from './page.js';

// TPL-01·02 템플릿. 변수 `{{오늘}}`·`{{today}}`(사용자 시간대 날짜), `{{나}}`·`{{me}}`(사용자 이름)는 적용 시점 값으로

export const TemplateScope = z.enum(['builtin', 'workspace', 'teamspace', 'user']);
export type TemplateScope = z.infer<typeof TemplateScope>;
export const TEMPLATE_VARIABLES = ['{{오늘}}', '{{today}}', '{{나}}', '{{me}}'] as const;

export const TemplateDto = z.object({
  id: z.uuid(),
  scope: TemplateScope,
  teamspaceId: z.uuid().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  icon: PageIcon.nullable(),
  /** 기본 템플릿 언어 (사용자 템플릿은 null) */
  locale: z.enum(['ko', 'en']).nullable(),
  title: z.string(),
  /** 편집·삭제 가능 (만든 사람 또는 그 범위의 관리자) */
  canManage: z.boolean(),
  updatedAt: IsoDateTime,
});
export type TemplateDto = z.infer<typeof TemplateDto>;

/** GET /templates?scope=&teamspaceId=&locale= — 볼 수 있는 것만 (기본 + 워크스페이스 + 내 팀스페이스 + 내 것) */
export const TemplateListQuery = z.object({
  scope: z.enum(['builtin', 'workspace', 'teamspace', 'user', 'all']).default('all'),
  teamspaceId: z.uuid().optional(),
  /** builtin의 언어. 없으면 사용자 언어(없으면 ko) */
  locale: z.enum(['ko', 'en']).optional(),
});
export type TemplateListQuery = z.input<typeof TemplateListQuery>;
export const TemplateListResponse = z.object({ items: z.array(TemplateDto) });
export type TemplateListResponse = z.infer<typeof TemplateListResponse>;

/** GET /templates/:id — 미리 보기 */
export const TemplateDetailDto = TemplateDto.extend({
  contentJson: z.looseObject({ type: z.literal('doc') }),
});
export type TemplateDetailDto = z.infer<typeof TemplateDetailDto>;

/**
 * POST /templates — 페이지를 템플릿으로 저장 (그 시점의 복사본). fromPageId에 template.save(edit),
 * scope teamspace는 그 팀스페이스 멤버, workspace는 관리자
 */
export const CreateTemplateBody = z
  .object({
    fromPageId: z.uuid(),
    scope: z.enum(['user', 'teamspace', 'workspace']),
    teamspaceId: z.uuid().optional(),
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(300).optional(),
  })
  .refine(
    (v) => (v.scope === 'teamspace') === !!v.teamspaceId,
    'teamspace 범위면 teamspaceId가 필요합니다',
  );
export type CreateTemplateBody = z.infer<typeof CreateTemplateBody>;

/** PATCH /templates/:id */
export const UpdateTemplateBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(300).nullable(),
    icon: PageIcon.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다');
export type UpdateTemplateBody = z.infer<typeof UpdateTemplateBody>;

/**
 * POST /templates/:id/apply — pageId: 그 페이지가 비어 있으면 제목·아이콘·본문을 채우고(page.edit),
 * 아니면 그 아래 새 하위 페이지. 위치(parentId|teamspaceId|private)를 주면 거기 새 페이지
 */
export const ApplyTemplateBody = PageLocationFields.extend({ pageId: z.uuid().optional() }).refine(
  (v) =>
    [v.pageId, v.parentId, v.teamspaceId, v.private].filter((x) => x !== undefined).length === 1,
  'pageId, parentId, teamspaceId, private 중 하나만',
);
export type ApplyTemplateBody = z.infer<typeof ApplyTemplateBody>;
export const ApplyTemplateResponse = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('filled'), pageId: z.uuid(), docVersion: z.number().int() }),
  z.object({ mode: z.literal('created'), created: CreatePageResponse }),
]);
export type ApplyTemplateResponse = z.infer<typeof ApplyTemplateResponse>;
