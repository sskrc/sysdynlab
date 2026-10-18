import { ChevronDown, ChevronUp } from 'lucide-react';
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MimeBundle, NotebookOutput } from '@webvensim/model';
import { cn } from '@/lib/utils';
import { parseAnsi } from './ansi';
import { renderMarkdown, sanitizeHtml } from './markdown';

/** Rich formats we can show, most preferred first (like Jupyter). */
const MIME_ORDER = ['text/html', 'image/svg+xml', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/markdown', 'application/json', 'text/latex', 'text/plain'];

function text(v: unknown): string {
  if (Array.isArray(v)) return v.join('');
  return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
}

export function Ansi({ children, className }: { children: string; className?: string }) {
  const segments = useMemo(() => parseAnsi(children), [children]);
  return (
    <pre className={cn('font-mono text-[12.5px] leading-[1.45] break-words whitespace-pre-wrap', className)}>
      {segments.map((s, i) =>
        s.color || s.background || s.bold || s.italic || s.underline || s.dim ? (
          <span
            key={i}
            style={{
              color: s.color,
              background: s.background,
              fontWeight: s.bold ? 600 : undefined,
              fontStyle: s.italic ? 'italic' : undefined,
              textDecoration: s.underline ? 'underline' : undefined,
              opacity: s.dim ? 0.7 : undefined,
            }}
          >
            {s.text}
          </span>
        ) : (
          s.text
        ),
      )}
    </pre>
  );
}

/** Styles for HTML output (inside its own shadow root, so they do not leak in either direction). */
const HTML_OUTPUT_CSS = `
:host { display: block; color: var(--fg); font-family: inherit; font-size: 13px; line-height: 1.5; }
* { box-sizing: border-box; }
table { border: none; border-collapse: collapse; font-variant-numeric: tabular-nums; font-size: 12px; margin: 2px 0; }
th, td { padding: 4px 10px; text-align: right; border: none; border-bottom: 1px solid var(--border); white-space: nowrap; }
thead th { border-bottom: 1px solid var(--border-strong); font-weight: 600; }
tbody th { font-weight: 600; }
tbody tr:nth-child(odd) { background: var(--surface-2); }
tbody tr:hover { background: var(--primary-soft); }
a { color: var(--primary); }
pre, code { font-family: 'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
img, svg { max-width: 100%; height: auto; }
`;

function HtmlOutput({ html }: { html: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${HTML_OUTPUT_CSS}</style>${sanitizeHtml(html, { allowStyleTags: true })}`;
  }, [html]);
  // `contain` keeps position:fixed content inside the output
  return <div ref={host} className="max-w-full overflow-x-auto [contain:content]" />;
}

function Markdown({ src }: { src: string }) {
  const html = useMemo(() => renderMarkdown(src), [src]);
  return <div className="nb-md [contain:content]" dangerouslySetInnerHTML={{ __html: html }} />;
}

function ImageOutput({ mime, data, metadata }: { mime: string; data: string; metadata?: Record<string, unknown> }) {
  const src = mime === 'image/svg+xml' ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data)}` : `data:${mime};base64,${data.replace(/\s+/g, '')}`;
  const md = (metadata?.[mime] ?? metadata) as { width?: number; height?: number } | undefined;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className="max-w-full rounded-sm bg-white"
      style={{ width: md?.width ? `${md.width}px` : undefined, height: 'auto' }}
    />
  );
}

function Rich({ data, metadata }: { data: MimeBundle; metadata?: Record<string, unknown> }) {
  const mime = MIME_ORDER.find((m) => data[m] !== undefined) ?? Object.keys(data)[0];
  if (!mime) return null;
  const value = data[mime];
  if (mime === 'text/html') return <HtmlOutput html={text(value)} />;
  if (mime.startsWith('image/')) return <ImageOutput mime={mime} data={text(value)} metadata={metadata} />;
  if (mime === 'text/markdown') return <Markdown src={text(value)} />;
  if (mime === 'application/json') return <pre className="font-mono text-[12.5px]">{JSON.stringify(value, null, 2)}</pre>;
  return <Ansi>{text(value)}</Ansi>;
}

/** Long text output scrolls (it can be expanded again). */
function Collapsible({ children, long }: { children: ReactNode; long: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (!long) return <>{children}</>;
  return (
    <div className="relative">
      <div className={cn(!expanded && 'scrollbar-thin max-h-[420px] overflow-y-auto')}>{children}</div>
      <button
        onClick={() => setExpanded(!expanded)}
        className="mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-fg-subtle hover:bg-surface-2 hover:text-fg"
      >
        {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        {expanded ? t('notebook.collapseOutput') : t('notebook.expandOutput')}
      </button>
    </div>
  );
}

function OutputItem({ output }: { output: NotebookOutput }) {
  switch (output.output_type) {
    case 'stream':
      return (
        <Collapsible long={output.text.split('\n').length > 30}>
          <Ansi className={cn(output.name === 'stderr' && 'rounded bg-danger-soft/50 px-1.5 py-0.5')}>{output.text}</Ansi>
        </Collapsible>
      );
    case 'error':
      return (
        <div className="rounded-md bg-danger-soft/60 px-2 py-1.5" data-testid="output-error">
          {output.traceback.length ? (
            <Collapsible long={output.traceback.join('\n').split('\n').length > 40}>
              <Ansi>{output.traceback.join('\n')}</Ansi>
            </Collapsible>
          ) : (
            <Ansi>{`${output.ename}: ${output.evalue}`}</Ansi>
          )}
        </div>
      );
    case 'display_data':
    case 'execute_result':
      return <Rich data={output.data} metadata={output.metadata} />;
  }
}

export const CellOutputs = memo(function CellOutputs({ outputs }: { outputs: NotebookOutput[] }) {
  if (!outputs.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 py-1.5" data-testid="cell-outputs">
      {outputs.map((o, i) => (
        <div key={i} className="min-w-0 overflow-x-auto">
          <OutputItem output={o} />
        </div>
      ))}
    </div>
  );
});
