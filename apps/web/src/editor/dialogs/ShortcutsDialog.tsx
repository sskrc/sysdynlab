import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/misc';

const GROUPS: { title: string; items: [string, string[]][] }[] = [
  {
    title: 'shortcuts.tools',
    items: [
      ['tools.select', ['V']],
      ['tools.hand', ['H']],
      ['tools.stock', ['S']],
      ['tools.flow', ['F']],
      ['tools.aux', ['A']],
      ['tools.connector', ['C']],
      ['tools.alias', ['G']],
      ['tools.comment', ['T']],
      ['tools.loop', ['L']],
      ['tools.graph', ['P']],
    ],
  },
  {
    title: 'shortcuts.editing',
    items: [
      ['shortcuts.rename', ['F2']],
      ['shortcuts.delete', ['Del']],
      ['shortcuts.undo', ['Ctrl', 'Z']],
      ['shortcuts.redo', ['Ctrl', 'Shift', 'Z']],
      ['shortcuts.copyPaste', ['Ctrl', 'C / V']],
      ['shortcuts.duplicate', ['Ctrl', 'D']],
      ['shortcuts.selectAll', ['Ctrl', 'A']],
      ['shortcuts.nudge', ['←↑↓→']],
      ['shortcuts.lockTool', ['Double-click']],
    ],
  },
  {
    title: 'shortcuts.view',
    items: [
      ['shortcuts.pan', ['Space', 'Drag']],
      ['shortcuts.zoom', ['Ctrl', 'Wheel']],
      ['shortcuts.fit', ['Ctrl', '0']],
      ['shortcuts.run', ['Ctrl', 'Enter']],
    ],
  },
];

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('shortcuts.title')} size="lg">
      <div className="grid gap-6 sm:grid-cols-2">
        {GROUPS.map((g) => (
          <div key={g.title}>
            <h3 className="mb-2 text-xs font-medium tracking-wide text-fg-subtle uppercase">{t(g.title)}</h3>
            <div className="space-y-1.5">
              {g.items.map(([label, keys]) => (
                <div key={label} className="flex items-center justify-between gap-3 text-sm">
                  <span>{t(label)}</span>
                  <span className="flex gap-1">
                    {keys.map((k) => (
                      <Kbd key={k}>{k === 'Double-click' ? t('shortcuts.doubleClick') : k}</Kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
