import { Button, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useNavigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useTeamspace } from '../../api/teamspaces';
import { errorText, t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { NotFoundPage } from '../errors/NotFoundPage';
import { newPage } from '../tree/actions';
import { useTeamspaceDialogs } from './dialogs-store';

/** 팀스페이스 첫 화면 + 06 §5.8 빈 팀스페이스 안내(UX-05) */
export function TeamspacePage() {
  const { teamspaceId = '' } = useParams();
  const ts = useTeamspace(teamspaceId);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const dialogs = useTeamspaceDialogs();
  useDocumentTitle(ts.data?.name ?? t('placeholder.teamspace'));
  if (ts.error instanceof ApiError && ts.error.status === 404) return <NotFoundPage />;
  if (!ts.data) return null;
  const canCreate = ts.data.allowedActions.includes('teamspace.create_root_page');
  return (
    <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 py-16">
      <div className="flex items-center gap-3">
        <span aria-hidden className="text-doc-title leading-none">
          {ts.data.icon ?? <Users size={36} className="text-tertiary" />}
        </span>
        <h1 className="text-doc-h1 font-bold text-primary">{ts.data.name}</h1>
      </div>
      {ts.data.description && (
        <p className="mt-2 text-ui-body text-secondary">{ts.data.description}</p>
      )}
      <p className="mt-1 text-ui-caption text-tertiary">
        {t('teamspace.memberCount', { count: ts.data.memberCount })}
      </p>
      <div className="mt-10 rounded-xl bg-subtle px-6 py-10 text-center">
        <p className="text-ui-body text-secondary">{t('teamspace.emptyTitle')}</p>
        <div className="mt-4 flex justify-center gap-2">
          {canCreate && (
            <Button
              variant="primary"
              onClick={() =>
                void newPage(qc, { teamspaceId: ts.data!.id })
                  .then((id) => nav(`/p/${id}`))
                  .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
              }
            >
              {t('teamspace.emptyNewPage')}
            </Button>
          )}
          <Button onClick={() => nav(`/templates?ts=${ts.data!.id}`)}>
            {t('teamspace.emptyTemplate')}
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              dialogs.open({ kind: 'settings', teamspaceId: ts.data!.id, tab: 'general' })
            }
          >
            {t('teamspace.settings')}
          </Button>
        </div>
      </div>
    </div>
  );
}
