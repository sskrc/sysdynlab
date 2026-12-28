import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { Model } from '@sysdynlab/model';
import { Spinner } from '@/components/ui/misc';
import i18n, { LANGUAGES } from '@/i18n';
import { setTheme } from '@/lib/theme';
import { EditorShell } from '@/editor/EditorPage';
import { EMBED_FEATURES } from '@/editor/features';
import { LocalSession, type SessionUser } from '@/editor/session/collab';
import type { EditorContextValue, EditorProject } from '@/editor/session/hooks';
import { EmbeddedFile, readMdl } from './EmbeddedFile';
import { EMBED_PROTOCOL, isHostMessage, type EmbedConfig, type EmbedMessage } from './protocol';

declare const __SYSDYNLAB_VERSION__: string;

const EMBED_USER: SessionUser = { id: 'embed', name: '', email: '', color: '#3b82f6', avatarUrl: null };

interface OpenFile {
  seq: number;
  name: string;
  readOnly: boolean;
  model: Model;
  text: string;
}

const framed = window.parent !== window;

export function applyConfig(config: EmbedConfig): void {
  if (config.theme === 'light' || config.theme === 'dark') setTheme(config.theme);
  const lang = config.lang?.slice(0, 2);
  if (lang && LANGUAGES.some((l) => l.code === lang) && i18n.resolvedLanguage !== lang) void i18n.changeLanguage(lang);
}

/** The editor in a frame of another application: one file at a time, sent and saved by that page. */
export function EmbedApp() {
  const { t } = useTranslation();
  const [file, setFile] = useState<OpenFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** the page's origin, fixed by its first `sdl:load`; until then only `sdl:ready` goes out */
  const hostOrigin = useRef<string | null>(null);
  const current = useRef<EmbeddedFile | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!framed) return;
    const post = (msg: EmbedMessage, transfer: Transferable[] = []) => {
      if (hostOrigin.current) window.parent.postMessage(msg, hostOrigin.current, transfer);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent) return;
      if (hostOrigin.current && e.origin !== hostOrigin.current) return;
      const msg: unknown = e.data;
      if (!isHostMessage(msg)) return;
      switch (msg.type) {
        case 'sdl:load': {
          hostOrigin.current = e.origin;
          applyConfig(msg);
          try {
            const { model, text, warnings } = readMdl(new Uint8Array(msg.data), i18n.t('defaults.view') + ' 1');
            current.current = null;
            setError(null);
            setFile({ seq: ++seq.current, name: msg.name, readOnly: !!msg.readOnly, model, text });
            post({ type: 'sdl:loaded', warnings: warnings.map((w) => ({ code: w.code, message: w.message, line: w.line, varName: w.varName })) });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            setFile(null);
            setError(message);
            post({ type: 'sdl:load-error', message });
          }
          return;
        }
        case 'sdl:config':
          applyConfig(msg);
          return;
        case 'sdl:save': {
          const f = current.current;
          if (!f) {
            post({ type: 'sdl:save-error', requestId: msg.requestId, message: 'No file is open' });
            return;
          }
          try {
            const bytes = f.serialize(msg.requestId);
            const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
            post({ type: 'sdl:save-data', requestId: msg.requestId, data }, [data]);
          } catch (err) {
            f.saveFailed(msg.requestId);
            post({ type: 'sdl:save-error', requestId: msg.requestId, message: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'sdl:saved':
          current.current?.saved(msg.requestId);
          return;
        case 'sdl:external-change': {
          const f = current.current;
          if (!f) return;
          let changed = false;
          try {
            changed = f.applyExternal(new Uint8Array(msg.data));
          } catch (err) {
            toast.error(t('embed.loadFailed'), { description: err instanceof Error ? err.message : String(err) });
          }
          if (changed) toast(t('embed.externalChange'));
          post({ type: 'sdl:external-applied', changed });
          return;
        }
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      post({ type: 'sdl:save-shortcut' });
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', onKey);
    window.parent.postMessage({ type: 'sdl:ready', protocol: EMBED_PROTOCOL, version: __SYSDYNLAB_VERSION__ } satisfies EmbedMessage, '*');
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKey);
    };
  }, [t]);

  const project = useMemo<EditorProject | null>(
    () => (file ? { id: `embed-${file.seq}`, name: file.name, role: file.readOnly ? 'viewer' : 'editor' } : null),
    [file],
  );

  if (!framed) return <Message>{t('embed.notFramed')}</Message>;
  if (error) return <Message tone="danger">{`${t('embed.loadFailed')}: ${error}`}</Message>;
  if (!file || !project) {
    return (
      <Message>
        <Spinner className="size-5" />
        {t('embed.waiting')}
      </Message>
    );
  }
  const onSession = ({ session }: EditorContextValue) => {
    const f = new EmbeddedFile(session, file.text, (dirty) => {
      if (hostOrigin.current) window.parent.postMessage({ type: 'sdl:changed', dirty } satisfies EmbedMessage, hostOrigin.current);
    });
    current.current = f;
    return () => {
      f.destroy();
      if (current.current === f) current.current = null;
    };
  };
  return (
    <EditorShell
      key={file.seq}
      project={project}
      features={EMBED_FEATURES}
      createSession={() => new LocalSession(project.id, EMBED_USER, { readOnly: file.readOnly, model: file.model })}
      onSession={onSession}
    />
  );
}

function Message({ children, tone }: { children: ReactNode; tone?: 'danger' }) {
  return (
    <div className={`flex h-full items-center justify-center gap-3 p-6 text-center text-sm ${tone === 'danger' ? 'text-danger' : 'text-fg-muted'}`}>
      {children}
    </div>
  );
}
