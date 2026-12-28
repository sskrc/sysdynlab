import { Activity, MousePointerClick, SlidersHorizontal, Sparkles, Waypoints } from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useFeatures } from '../session/hooks';
import { useUI, type RightTab } from '../state/uiStore';
import { InspectPanel } from './InspectPanel';
import { ModelPanel } from './ModelPanel';
import { AnalysisPanel } from '../analysis/AnalysisPanel';
import { LiveTuningPanel } from './LiveTuningPanel';

const AiPanel = lazy(() => import('../ai/AiPanel'));

export function RightPanel() {
  const { t } = useTranslation();
  const { ai } = useFeatures();
  const chosen = useUI((s) => s.rightTab);
  // the AI tab was open last time, on a server that has no AI (any more)
  const tab = chosen === 'ai' && !ai ? 'inspect' : chosen;
  // loaded when first opened, then kept (the draft, the scroll position)
  const [aiSeen, setAiSeen] = useState(false);
  if (tab === 'ai' && !aiSeen) setAiSeen(true);
  // a narrow panel scrolls its tabs: keep the chosen one in sight
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-state="active"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab]);
  return (
    <Tabs value={tab} onValueChange={(v) => useUI.getState().set({ rightTab: v as RightTab })} className="flex h-full flex-col">
      <TabsList ref={list} className={cn('shrink-0 border-b border-border px-2 py-1.5', ai && '[&>button]:px-2')}>
        <TabsTrigger value="inspect">
          <MousePointerClick />
          {t('panels.inspect')}
        </TabsTrigger>
        <TabsTrigger value="model">
          <Waypoints />
          {t('panels.model')}
        </TabsTrigger>
        <TabsTrigger value="analysis">
          <Activity />
          {t('panels.analysis')}
        </TabsTrigger>
        <TabsTrigger value="liveTuning">
          <SlidersHorizontal />
          {t('panels.liveTuning')}
        </TabsTrigger>
        {ai && (
          <TabsTrigger value="ai" data-testid="ai-tab">
            <Sparkles />
            {t('panels.ai')}
          </TabsTrigger>
        )}
      </TabsList>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <TabsContent value="inspect" className="p-4">
          <InspectPanel />
        </TabsContent>
        <TabsContent value="model" className="p-4">
          <ModelPanel />
        </TabsContent>
        <TabsContent value="analysis" className="h-full">
          <AnalysisPanel />
        </TabsContent>
        <TabsContent value="liveTuning" className="p-4">
          <LiveTuningPanel />
        </TabsContent>
        {ai && aiSeen && (
          <TabsContent value="ai" className="h-full data-[state=inactive]:hidden" forceMount>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Spinner className="size-5 text-fg-subtle" />
                </div>
              }
            >
              <AiPanel />
            </Suspense>
          </TabsContent>
        )}
      </div>
    </Tabs>
  );
}
