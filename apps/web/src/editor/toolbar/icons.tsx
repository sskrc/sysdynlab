import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;

const base = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function StockIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <rect x="4" y="6.5" width="16" height="11" rx="1.5" />
    </svg>
  );
}

export function FlowIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <path d="M2 10.2h17M2 13.8h17" />
      <path d="M18.5 8l3.5 4-3.5 4" />
      <path d="M8.5 7.5l3.5 4.5 3.5-4.5zM8.5 16.5l3.5-4.5 3.5 4.5z" fill="var(--surface)" />
    </svg>
  );
}

export function AuxIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <circle cx="12" cy="12" r="7.5" strokeDasharray="2.5 2" />
      <path d="M9.2 9.5l5.6 5M14.8 9.5l-5.6 5" />
    </svg>
  );
}

export function ConnectorIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <path d="M4 18C6 9 13 5 19.5 6.5" />
      <path d="M16 3.8l3.8 2.8-3 3.6" />
    </svg>
  );
}

export function AliasIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <path d="M8 6l-5 6 5 6M16 6l5 6-5 6" />
      <circle cx="12" cy="12" r="2" />
    </svg>
  );
}

export function LoopIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <path d="M19 12a7 7 0 1 1-2.1-5" />
      <path d="M17.5 3.5v4h-4" />
      <text x="12" y="15.2" textAnchor="middle" fontSize="8.5" fontWeight="700" stroke="none" fill="currentColor">R</text>
    </svg>
  );
}

export function CloudIcon(p: P) {
  return (
    <svg {...base} {...p}>
      <path d="M7 18a4 4 0 0 1-.5-8A5.5 5.5 0 0 1 17 8.5a4.5 4.5 0 0 1 .5 9.5z" />
    </svg>
  );
}
