import { ChartSpline, Database } from 'lucide-react';
import type { VariableKind } from '@webvensim/model';
import { cn } from '@/lib/utils';
import { AuxIcon, FlowIcon, StockIcon } from '../toolbar/icons';

export function VariableKindIcon({ kind, className }: { kind: VariableKind; className?: string }) {
  const cls = cn('size-3.5 shrink-0 text-fg-subtle', className);
  switch (kind) {
    case 'stock':
      return <StockIcon className={cls} />;
    case 'flow':
      return <FlowIcon className={cls} />;
    case 'lookup':
      return <ChartSpline className={cls} />;
    case 'data':
      return <Database className={cls} />;
    default:
      return <AuxIcon className={cls} />;
  }
}
