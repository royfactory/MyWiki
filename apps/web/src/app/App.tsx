import { ToastProvider, TooltipProvider } from '@libro/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { queryClient } from '../api/queries';
import { t } from '../i18n';
import { BASE_PATH } from '../lib/basePath';
import { routes } from './routes';

const router = createBrowserRouter(routes, { basename: BASE_PATH || '/' });

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ToastProvider closeLabel={t('common.close')} regionLabel={t('common.notifications')}>
          <RouterProvider router={router} />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
