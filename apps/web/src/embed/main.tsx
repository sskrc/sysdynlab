import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { registerBuiltinPlugins } from '@/plugins';
import '@/i18n';
import '@/index.css';
import { applyConfig, EmbedApp } from './EmbedApp';

// The editor for other applications (embed.html, docs/EMBEDDING.md): no server, no accounts.
// `?theme=dark&lang=ja` in the address gives the first paint the page's look; `sdl:load` and
// `sdl:config` set it afterwards.
registerBuiltinPlugins();
const params = new URLSearchParams(location.search);
const theme = params.get('theme');
applyConfig({
  theme: theme === 'dark' || theme === 'light' ? theme : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  lang: params.get('lang') ?? undefined,
});

// Nothing in the editor talks to a server here; the client is there for components that ask for one.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={400} skipDelayDuration={150}>
        <MemoryRouter>
          <EmbedApp />
        </MemoryRouter>
        <Toaster position="bottom-right" richColors closeButton />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
