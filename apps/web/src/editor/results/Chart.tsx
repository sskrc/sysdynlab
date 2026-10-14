import { CustomChart, LineChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, LegendComponent, TooltipComponent, MarkLineComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { useEffect, useRef } from 'react';
import { useTheme } from '@/lib/theme';
import { formatNumber } from '@/lib/utils';

echarts.use([LineChart, CustomChart, GridComponent, TooltipComponent, LegendComponent, DataZoomComponent, MarkLineComponent, CanvasRenderer]);

export interface ChartSeries {
  name: string;
  color: string;
  time: Float64Array;
  data: Float64Array;
  dashed?: boolean;
  width?: number;
}

export interface ChartBand {
  name: string;
  color: string;
  time: Float64Array;
  lower: Float64Array;
  upper: Float64Array;
  opacity?: number;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

function toPairs(time: Float64Array, data: Float64Array, maxPoints = 4000): [number, number | null][] {
  const n = Math.min(time.length, data.length);
  const step = Math.max(1, Math.ceil(n / maxPoints));
  const out: [number, number | null][] = [];
  for (let i = 0; i < n; i += step) out.push([time[i], Number.isFinite(data[i]) ? data[i] : null]);
  if ((n - 1) % step !== 0 && n > 0) out.push([time[n - 1], Number.isFinite(data[n - 1]) ? data[n - 1] : null]);
  return out;
}

export function Chart({
  series,
  bands,
  xLabel,
  yLabel,
  compact,
  showLegend = true,
  zeroBased,
  className,
}: {
  series: ChartSeries[];
  bands?: ChartBand[];
  xLabel?: string;
  yLabel?: string;
  compact?: boolean;
  showLegend?: boolean;
  zeroBased?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const [theme] = useTheme();

  useEffect(() => {
    const el = ref.current!;
    chart.current = echarts.init(el, undefined, { renderer: 'canvas' });
    const ro = new ResizeObserver(() => chart.current?.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const fg = cssVar('--fg-muted');
    const grid = cssVar('--border');
    const surface = cssVar('--surface');
    const text = cssVar('--fg');
    // bands are drawn as polygons; invisible min/max lines keep them inside the y-axis extent
    const bandSeries = (bands ?? []).flatMap((b) => {
      const n = Math.min(b.time.length, b.lower.length, b.upper.length);
      const step = Math.max(1, Math.ceil(n / 1500));
      const idx: number[] = [];
      for (let i = 0; i < n; i += step) idx.push(i);
      if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
      return [
        {
          name: b.name,
          type: 'custom' as const,
          silent: true,
          z: 1,
          data: [0],
          tooltip: { show: false },
          renderItem: (_p: unknown, api: { coord: (v: [number, number]) => number[] }) => {
            const pts: number[][] = [];
            for (const i of idx) if (Number.isFinite(b.upper[i])) pts.push(api.coord([b.time[i], b.upper[i]]));
            for (let k = idx.length - 1; k >= 0; k--) {
              const i = idx[k];
              if (Number.isFinite(b.lower[i])) pts.push(api.coord([b.time[i], b.lower[i]]));
            }
            return { type: 'polygon', shape: { points: pts }, style: { fill: b.color, opacity: b.opacity ?? 0.25 } };
          },
        },
        ...[b.lower, b.upper].map((d, k) => ({
          name: `${b.name}-${k}`,
          type: 'line' as const,
          data: toPairs(b.time, d),
          lineStyle: { opacity: 0 },
          symbol: 'none',
          silent: true,
          tooltip: { show: false },
        })),
      ];
    });
    c.setOption(
      {
        animation: false,
        backgroundColor: 'transparent',
        textStyle: { fontFamily: 'Inter, "Noto Sans JP", system-ui, sans-serif' },
        grid: compact ? { left: 44, right: 10, top: 10, bottom: 22 } : { left: 56, right: 18, top: showLegend || yLabel ? 40 : 14, bottom: 42 },
        legend: showLegend && !compact
          ? { type: 'scroll', top: 4, left: yLabel ? 140 : 8, right: 8, textStyle: { color: fg, fontSize: 11 }, icon: 'roundRect', itemWidth: 14, itemHeight: 3, data: series.map((s) => s.name) }
          : { show: false },
        tooltip: {
          trigger: 'axis',
          backgroundColor: surface,
          borderColor: grid,
          textStyle: { color: text, fontSize: 11 },
          valueFormatter: (v: unknown) => (typeof v === 'number' ? formatNumber(v, 5) : String(v ?? '')),
          axisPointer: { type: 'line', lineStyle: { color: fg, type: 'dashed' } },
        },
        xAxis: {
          type: 'value',
          name: xLabel,
          nameLocation: 'middle',
          nameGap: 26,
          nameTextStyle: { color: fg, fontSize: 11 },
          min: 'dataMin',
          max: 'dataMax',
          axisLine: { lineStyle: { color: grid } },
          axisLabel: { color: fg, fontSize: 10, formatter: (v: number) => formatNumber(v, 4) },
          splitLine: { show: false },
        },
        yAxis: {
          type: 'value',
          name: yLabel,
          nameGap: 14,
          nameTextStyle: { color: fg, fontSize: 11, align: 'left', width: 130, overflow: 'truncate' },
          scale: !zeroBased,
          axisLine: { show: false },
          axisLabel: { color: fg, fontSize: 10, formatter: (v: number) => formatNumber(v, 4) },
          splitLine: { lineStyle: { color: grid, opacity: 0.7 } },
        },
        dataZoom: compact ? [] : [{ type: 'inside', xAxisIndex: 0, filterMode: 'none' }],
        series: [
          ...bandSeries,
          ...series.map((s) => ({
            name: s.name,
            type: 'line' as const,
            data: toPairs(s.time, s.data),
            showSymbol: false,
            symbol: 'circle',
            symbolSize: 5,
            connectNulls: false,
            lineStyle: { width: s.width ?? (compact ? 1.6 : 2), color: s.color, type: s.dashed ? 'dashed' : 'solid' },
            itemStyle: { color: s.color },
            emphasis: { focus: 'series' as const },
          })),
        ],
      },
      { notMerge: true },
    );
  }, [series, bands, xLabel, yLabel, compact, showLegend, zeroBased, theme]);

  return <div ref={ref} className={className ?? 'h-full w-full'} />;
}
