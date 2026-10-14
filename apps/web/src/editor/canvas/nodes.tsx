import { memo } from 'react';
import type { CommentElement, Connector, FlowElement, SketchElement } from '@webvensim/model';
import { connectorGeometry, VALVE_R, type ElementGeometry, type FlowGeom, type LabelGeom, type Shape } from './geometry';

export const INK = 'var(--diagram-ink)';
export const SELECT = 'var(--primary)';

export interface NodeProps {
  el: SketchElement;
  geom: ElementGeometry;
  name?: string;
  selected: boolean;
  /** variable has errors */
  error?: boolean;
  /** variable has no equation yet */
  undefinedEq?: boolean;
  highlighted?: boolean;
  /** remote selection color */
  remoteColor?: string;
  kind?: string;
  sparkline?: Float64Array | null;
  hidden?: boolean;
}

export function Label({
  label,
  color = INK,
  bold,
  italic,
  fontSize = 12,
}: {
  label: LabelGeom;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
}) {
  const { layout } = label;
  return (
    <text
      x={label.x}
      y={label.y}
      fill={color}
      fontSize={fontSize}
      fontWeight={bold ? 600 : 400}
      fontStyle={italic ? 'italic' : undefined}
      textAnchor="middle"
      style={{ pointerEvents: 'none', userSelect: 'none' }}
    >
      {layout.lines.map((line, i) => (
        <tspan key={i} x={label.x} dy={i === 0 ? layout.lineHeight * 0.78 : layout.lineHeight}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

function SelectionBox({ geom, color = SELECT, dashed }: { geom: ElementGeometry; color?: string; dashed?: boolean }) {
  const b = geom.bounds;
  return (
    <rect
      x={b.x - 4}
      y={b.y - 4}
      width={b.w + 8}
      height={b.h + 8}
      rx={5}
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeDasharray={dashed ? '4 3' : undefined}
      vectorEffect="non-scaling-stroke"
      style={{ pointerEvents: 'none' }}
    />
  );
}

function HighlightGlow({ geom }: { geom: ElementGeometry }) {
  const b = geom.bounds;
  return (
    <rect
      x={b.x - 6}
      y={b.y - 6}
      width={b.w + 12}
      height={b.h + 12}
      rx={8}
      fill="var(--warning)"
      fillOpacity={0.18}
      stroke="var(--warning)"
      strokeWidth={1.5}
      style={{ pointerEvents: 'none' }}
    />
  );
}

function Sparkline({ data, x, y, w, h }: { data: Float64Array; x: number; y: number; w: number; h: number }) {
  if (data.length < 2) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const v of data) {
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) return null;
  const range = max - min || 1;
  const step = Math.max(1, Math.floor(data.length / 80));
  let d = '';
  for (let i = 0; i < data.length; i += step) {
    const px = x + (i / (data.length - 1)) * w;
    const py = y + h - ((data[i] - min) / range) * h;
    d += `${d ? 'L' : 'M'}${px.toFixed(1)},${(Number.isFinite(py) ? py : y + h).toFixed(1)}`;
  }
  return (
    <g style={{ pointerEvents: 'none' }}>
      <rect x={x - 2} y={y - 2} width={w + 4} height={h + 4} rx={3} fill="var(--surface)" stroke="var(--border)" strokeWidth={0.75} />
      <path d={d} fill="none" stroke="var(--primary)" strokeWidth={1.3} strokeLinejoin="round" />
    </g>
  );
}

function decorations(p: NodeProps) {
  return (
    <>
      {p.highlighted && <HighlightGlow geom={p.geom} />}
      {p.selected && <SelectionBox geom={p.geom} />}
      {!p.selected && p.remoteColor && <SelectionBox geom={p.geom} color={p.remoteColor} dashed />}
    </>
  );
}

function labelColor(p: NodeProps): string {
  if (p.error) return 'var(--danger)';
  return p.el.style?.color ?? INK;
}

export const StockNode = memo(function StockNode(p: NodeProps) {
  const s = p.geom.shape as Extract<Shape, { kind: 'rect' }>;
  const style = p.el.style;
  return (
    <g data-hit="element" data-id={p.el.id} data-name={p.name} style={{ cursor: 'default' }}>
      {decorations(p)}
      <rect
        x={s.cx - s.w / 2}
        y={s.cy - s.h / 2}
        width={s.w}
        height={s.h}
        rx={3}
        fill={style?.fill ?? 'var(--diagram-stock)'}
        stroke={p.error ? 'var(--danger)' : (style?.color ?? INK)}
        strokeWidth={1.4}
      />
      {p.undefinedEq && <UndefinedMark x={s.cx + s.w / 2 - 6} y={s.cy - s.h / 2 + 6} />}
      {p.geom.label && <Label label={p.geom.label} color={labelColor(p)} bold={style?.bold} italic={style?.italic} fontSize={style?.fontSize} />}
      {p.sparkline && <Sparkline data={p.sparkline} x={s.cx - 26} y={s.cy + s.h / 2 + 4} w={52} h={16} />}
    </g>
  );
});

function UndefinedMark({ x, y }: { x: number; y: number }) {
  return <circle cx={x} cy={y} r={3} fill="var(--warning)" style={{ pointerEvents: 'none' }} />;
}

export const AuxNode = memo(function AuxNode(p: NodeProps) {
  const el = p.el as Extract<SketchElement, { type: 'aux' | 'alias' }>;
  const style = el.style;
  const isAlias = el.type === 'alias';
  const shape = el.type === 'aux' ? (el.shape ?? 'none') : 'none';
  const b = p.geom.bounds;
  const s = p.geom.shape;
  return (
    <g data-hit="element" data-id={el.id} data-name={isAlias ? `<${p.name}>` : p.name}>
      {decorations(p)}
      {/* invisible hit area */}
      <rect x={b.x} y={b.y} width={b.w} height={b.h} fill="transparent" />
      {shape === 'circle' && s.kind === 'circle' && (
        <circle cx={s.cx} cy={s.cy} r={s.r} fill={style?.fill ?? 'var(--surface)'} stroke={style?.color ?? INK} strokeWidth={1.2} />
      )}
      {shape === 'box' && (
        <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={3} fill={style?.fill ?? 'var(--surface)'} stroke={style?.color ?? INK} strokeWidth={1.2} />
      )}
      {shape === 'diamond' && (
        <path
          d={`M${el.x},${b.y - 4} L${b.x + b.w + 6},${el.y} L${el.x},${b.y + b.h + 4} L${b.x - 6},${el.y} Z`}
          fill={style?.fill ?? 'var(--surface)'}
          stroke={style?.color ?? INK}
          strokeWidth={1.2}
        />
      )}
      {p.kind === 'lookup' && !isAlias && <LookupGlyph x={b.x - 9} y={el.y} />}
      {p.kind === 'data' && !isAlias && <DataGlyph x={b.x - 9} y={el.y} />}
      {p.undefinedEq && !isAlias && <UndefinedMark x={b.x + b.w + 3} y={b.y + 2} />}
      {p.geom.label && (
        <Label
          label={p.geom.label}
          color={isAlias ? 'var(--fg-subtle)' : labelColor(p)}
          bold={style?.bold}
          italic={style?.italic}
          fontSize={style?.fontSize}
        />
      )}
      {p.sparkline && <Sparkline data={p.sparkline} x={el.x - 22} y={b.y + b.h + 3} w={44} h={14} />}
    </g>
  );
});

function LookupGlyph({ x, y }: { x: number; y: number }) {
  return (
    <path
      d={`M${x - 5},${y + 4} L${x - 2},${y + 1} L${x + 1},${y + 2} L${x + 5},${y - 4}`}
      fill="none"
      stroke="var(--primary)"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ pointerEvents: 'none' }}
    />
  );
}

function DataGlyph({ x, y }: { x: number; y: number }) {
  return (
    <g style={{ pointerEvents: 'none' }} fill="var(--primary)">
      <circle cx={x - 4} cy={y + 3} r={1.4} />
      <circle cx={x} cy={y - 1} r={1.4} />
      <circle cx={x + 4} cy={y - 3} r={1.4} />
    </g>
  );
}

export const FlowValve = memo(function FlowValve(p: NodeProps & { vertical: boolean }) {
  const el = p.el as FlowElement;
  const r = VALVE_R;
  const style = el.style;
  const x = el.x;
  const y = el.y;
  // bow-tie valve perpendicular to the pipe
  const d = p.vertical
    ? `M${x - r},${y - r * 0.75} L${x - r},${y + r * 0.75} L${x},${y} Z M${x + r},${y - r * 0.75} L${x + r},${y + r * 0.75} L${x},${y} Z`
    : `M${x - r * 0.75},${y - r} L${x + r * 0.75},${y - r} L${x},${y} Z M${x - r * 0.75},${y + r} L${x + r * 0.75},${y + r} L${x},${y} Z`;
  return (
    <g data-hit="element" data-id={el.id} data-name={p.name}>
      {decorations(p)}
      <circle cx={x} cy={y} r={r + 2} fill="transparent" />
      {p.geom.label && (
        <rect
          x={p.geom.label.x - p.geom.label.layout.width / 2 - 2}
          y={p.geom.label.y - 1}
          width={p.geom.label.layout.width + 4}
          height={p.geom.label.layout.height + 2}
          fill="transparent"
        />
      )}
      <path d={d} fill={style?.fill ?? 'var(--surface)'} stroke={p.error ? 'var(--danger)' : (style?.color ?? INK)} strokeWidth={1.3} strokeLinejoin="round" />
      {p.undefinedEq && <UndefinedMark x={x + r + 2} y={y - r} />}
      {p.geom.label && <Label label={p.geom.label} color={labelColor(p)} bold={style?.bold} italic={style?.italic} fontSize={style?.fontSize} />}
      {p.sparkline && p.geom.label && (
        <Sparkline data={p.sparkline} x={x - 22} y={p.geom.label.y + p.geom.label.layout.height + 3} w={44} h={14} />
      )}
    </g>
  );
});

export const FlowPipe = memo(function FlowPipe({
  flow,
  g,
  selected,
  highlighted,
}: {
  flow: FlowElement;
  g: FlowGeom;
  selected: boolean;
  highlighted?: boolean;
}) {
  const color = flow.style?.color ?? INK;
  return (
    <g data-hit="element" data-id={flow.id}>
      {highlighted && <path d={g.path} fill="none" stroke="var(--warning)" strokeOpacity={0.35} strokeWidth={14} />}
      {selected && <path d={g.path} fill="none" stroke={SELECT} strokeOpacity={0.25} strokeWidth={12} />}
      <path d={g.path} fill="none" stroke="transparent" strokeWidth={12} />
      <path d={g.path} fill="none" stroke={color} strokeWidth={6.5} strokeLinejoin="miter" />
      <path d={g.path} fill="none" stroke="var(--diagram-pipe-fill)" strokeWidth={3.6} strokeLinejoin="miter" />
      <polygon points={g.arrow} fill="var(--diagram-pipe-fill)" stroke={color} strokeWidth={1.3} strokeLinejoin="round" />
    </g>
  );
});

export const CloudNode = memo(function CloudNode(p: NodeProps) {
  const s = p.geom.shape as Extract<Shape, { kind: 'rect' }>;
  const w = s.w;
  const h = s.h;
  const x = s.cx - w / 2;
  const y = s.cy - h / 2;
  const sx = w / 34;
  const sy = h / 22;
  return (
    <g data-hit="element" data-id={p.el.id}>
      {decorations(p)}
      <g transform={`translate(${x},${y}) scale(${sx},${sy})`}>
        <path
          d="M8.5 19.5 C3.5 19.5 1.5 16.5 2.5 13.5 C3 11.2 5 10 7 10.2 C7.5 6 11 3.5 15 4 C18 4.3 20.2 6.2 21 8.6 C22.2 7.5 24.6 7.2 26.4 8.4 C28.4 9.6 29 11.6 28.6 13 C31.2 13.4 32.6 15.4 32 17.4 C31.6 18.8 30.2 19.5 28.6 19.5 Z"
          fill="var(--surface)"
          stroke={p.el.style?.color ?? INK}
          strokeWidth={1.3}
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </g>
  );
});

export const CommentNode = memo(function CommentNode(p: NodeProps) {
  const el = p.el as CommentElement;
  const s = p.geom.shape;
  const shape = el.shape ?? 'none';
  const style = el.style;
  if ((shape === 'loop-cw' || shape === 'loop-ccw') && s.kind === 'circle') {
    const r = s.r;
    const cw = shape === 'loop-cw';
    // 300° arc with an arrow head
    const a0 = -Math.PI / 2 + (cw ? 0.5 : -0.5);
    const a1 = a0 + (cw ? 1 : -1) * (Math.PI * 2 - 1.0);
    const p0 = { x: s.cx + r * Math.cos(a0), y: s.cy + r * Math.sin(a0) };
    const p1 = { x: s.cx + r * Math.cos(a1), y: s.cy + r * Math.sin(a1) };
    const tang = { x: -Math.sin(a1) * (cw ? 1 : -1), y: Math.cos(a1) * (cw ? 1 : -1) };
    const perp = { x: -tang.y, y: tang.x };
    const tip = { x: p1.x + tang.x * 6, y: p1.y + tang.y * 6 };
    const arrow = `${tip.x},${tip.y} ${p1.x + perp.x * 4},${p1.y + perp.y * 4} ${p1.x - perp.x * 4},${p1.y - perp.y * 4}`;
    const color = style?.color ?? INK;
    return (
      <g data-hit="element" data-id={el.id}>
        {decorations(p)}
        <circle cx={s.cx} cy={s.cy} r={r} fill="transparent" />
        <path d={`M${p0.x},${p0.y} A${r},${r} 0 1 ${cw ? 1 : 0} ${p1.x},${p1.y}`} fill="none" stroke={color} strokeWidth={1.4} />
        <polygon points={arrow} fill={color} />
        {p.geom.label && <Label label={p.geom.label} color={color} bold fontSize={style?.fontSize} />}
      </g>
    );
  }
  const b = p.geom.bounds;
  return (
    <g data-hit="element" data-id={el.id}>
      {decorations(p)}
      <rect
        x={b.x}
        y={b.y}
        width={b.w}
        height={b.h}
        rx={6}
        fill={shape === 'box' ? (style?.fill ?? 'var(--warning-soft)') : 'transparent'}
        stroke={shape === 'box' ? (style?.color ?? 'var(--border-strong)') : 'none'}
        strokeWidth={1}
      />
      {p.geom.label && (
        <Label label={p.geom.label} color={style?.color ?? 'var(--fg-muted)'} bold={style?.bold} italic={style?.italic ?? shape === 'none'} fontSize={style?.fontSize} />
      )}
    </g>
  );
});

export const ConnectorEdge = memo(function ConnectorEdge({
  conn,
  fromShape,
  toShape,
  selected,
  highlighted,
  remoteColor,
}: {
  conn: Connector;
  fromShape: Shape;
  toShape: Shape;
  selected: boolean;
  highlighted?: boolean;
  remoteColor?: string;
}) {
  const g = connectorGeometry(fromShape, toShape, conn.curve);
  if (!g) return null;
  const color = conn.color ?? (highlighted ? 'var(--warning)' : 'var(--fg-muted)');
  const pol = conn.polarity;
  return (
    <g data-hit="connector" data-id={conn.id}>
      {(selected || remoteColor) && (
        <path d={g.path} fill="none" stroke={selected ? SELECT : remoteColor} strokeOpacity={0.3} strokeWidth={7} strokeLinecap="round" />
      )}
      <path d={g.path} fill="none" stroke="transparent" strokeWidth={10} />
      <path
        d={g.path}
        fill="none"
        stroke={selected ? SELECT : color}
        strokeWidth={highlighted ? 2 : 1.25}
        strokeDasharray={conn.dashed ? '5 4' : undefined}
      />
      <polygon points={g.arrow} fill={selected ? SELECT : color} />
      {conn.delay && <DelayMark mid={g.mid} tangent={g.midTangent} color={selected ? SELECT : color} />}
      {pol && (
        <text
          x={g.polarityPos.x}
          y={g.polarityPos.y + 4.5}
          textAnchor="middle"
          fontSize={pol === '?' ? 12 : 14}
          fontWeight={700}
          fill={pol === '-' ? 'var(--danger)' : pol === '+' ? 'var(--success)' : color}
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          {pol === '-' ? '−' : pol}
        </text>
      )}
    </g>
  );
});

function DelayMark({ mid, tangent, color }: { mid: { x: number; y: number }; tangent: { x: number; y: number }; color: string }) {
  const perp = { x: -tangent.y, y: tangent.x };
  const L = 6;
  const lines = [-2.5, 2.5].map((off) => {
    const c = { x: mid.x + tangent.x * off, y: mid.y + tangent.y * off };
    return `M${c.x - perp.x * L},${c.y - perp.y * L} L${c.x + perp.x * L},${c.y + perp.y * L}`;
  });
  return <path d={lines.join(' ')} stroke={color} strokeWidth={1.4} />;
}
