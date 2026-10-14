import { memo } from 'react';
import type { Peer } from '../session/collab';

export const RemoteCursors = memo(function RemoteCursors({ peers, viewId, zoom }: { peers: Peer[]; viewId: string; zoom: number }) {
  const k = 1 / zoom;
  return (
    <g style={{ pointerEvents: 'none' }}>
      {peers
        .filter((p) => p.view === viewId && p.cursor)
        .map((p) => (
          <g
            key={p.clientId}
            transform={`translate(${p.cursor!.x},${p.cursor!.y}) scale(${k})`}
            style={{ transition: 'transform 80ms linear' }}
          >
            <path
              d="M0,0 L0,16 L4.5,12 L8,19.5 L10.5,18.3 L7.2,11 L13,11 Z"
              fill={p.user.color}
              stroke="#fff"
              strokeWidth={1.2}
              strokeLinejoin="round"
            />
            <g transform="translate(12,20)">
              <rect
                x={0}
                y={0}
                rx={4}
                height={18}
                width={Math.max(24, p.user.name.length * 6.6 + 12)}
                fill={p.user.color}
              />
              <text x={6} y={12.5} fontSize={11} fontWeight={600} fill="#fff">
                {p.user.name}
              </text>
            </g>
          </g>
        ))}
    </g>
  );
});
