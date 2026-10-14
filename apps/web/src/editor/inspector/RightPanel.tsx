import { Activity, MousePointerClick, SlidersHorizontal, Waypoints } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useUI, type RightTab } from '../state/uiStore';
import { InspectPanel } from './InspectPanel';
import { ModelPanel } from './ModelPanel';
import { AnalysisPanel } from '../analysis/AnalysisPanel';
import { SynthesimPanel } from './SynthesimPanel';

export function RightPanel() {
  const { t } = useTranslation();
  const tab = useUI((s) => s.rightTab);
  return (
    <Tabs value={tab} onValueChange={(v) => useUI.getState().set({ rightTab: v as RightTab })} className="flex h-full flex-col">
      <TabsList className="shrink-0 border-b border-border px-2 py-1.5">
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
        <TabsTrigger value="synthesim">
          <SlidersHorizontal />
          {t('panels.synthesim')}
        </TabsTrigger>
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
        <TabsContent value="synthesim" className="p-4">
          <SynthesimPanel />
        </TabsContent>
      </div>
    </Tabs>
  );
}
