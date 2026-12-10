import {
  ApplyTemplateResponse,
  TemplateDetailDto,
  TemplateDto,
  TemplateListResponse,
  type ApplyTemplateBody,
  type CreateTemplateBody,
  type UpdateTemplateBody,
} from '@libro/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';
import { upsertTreeItem } from './tree-cache';
import { LANGUAGE } from '../i18n';

// TPL-01·02 템플릿

export type TemplateTab = 'all' | 'builtin' | 'workspace' | 'teamspace' | 'user';

export const useTemplates = (scope: TemplateTab, teamspaceId?: string) =>
  useQuery({
    queryKey: qk.templates(scope, teamspaceId ?? ''),
    queryFn: async () => {
      const p = new URLSearchParams({ scope, locale: LANGUAGE });
      if (teamspaceId) p.set('teamspaceId', teamspaceId);
      return TemplateListResponse.parse(await api('GET', `/templates?${p}`)).items;
    },
    staleTime: 60_000,
  });

export const useTemplate = (id: string | null) =>
  useQuery({
    queryKey: qk.template(id ?? ''),
    enabled: !!id,
    queryFn: async () => TemplateDetailDto.parse(await api('GET', `/templates/${id}`)),
  });

export async function createTemplate(qc: QueryClient, body: CreateTemplateBody) {
  const r = TemplateDto.parse(await api('POST', '/templates', { body }));
  void qc.invalidateQueries({ queryKey: qk.templatesAll });
  return r;
}
export async function updateTemplate(qc: QueryClient, id: string, body: UpdateTemplateBody) {
  const r = TemplateDto.parse(await api('PATCH', `/templates/${id}`, { body }));
  void qc.invalidateQueries({ queryKey: qk.templatesAll });
  qc.removeQueries({ queryKey: qk.template(id) });
  return r;
}
export async function deleteTemplate(qc: QueryClient, id: string) {
  await api('DELETE', `/templates/${id}`);
  void qc.invalidateQueries({ queryKey: qk.templatesAll });
}

/** 적용: 빈 페이지면 채우고(filled), 아니면 새 페이지(created) */
export async function applyTemplate(qc: QueryClient, id: string, body: ApplyTemplateBody) {
  const r = ApplyTemplateResponse.parse(await api('POST', `/templates/${id}/apply`, { body }));
  if (r.mode === 'created') upsertTreeItem(qc, r.created.treeItem);
  else void qc.invalidateQueries({ queryKey: qk.page(r.pageId) });
  return r;
}
