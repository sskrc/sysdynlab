import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, Copy, Download, KeyRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge, Switch } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApiError, api } from '@/lib/api';
import { cn, downloadBlob, downloadText } from '@/lib/utils';

function copy(text: string, done: string) {
  void navigator.clipboard?.writeText(text);
  toast.success(done);
}

/** A copyable snippet; with `file`, it can also be saved as that file. */
function Snippet({ text, file }: { text: string; file?: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative mt-2">
      <pre className="scrollbar-thin overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 pr-18 font-mono text-[11.5px] leading-relaxed whitespace-pre">
        {text}
      </pre>
      <div className="absolute top-1.5 right-1.5 flex">
        {file && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('settings.ai.downloadFile', { file })}
            title={t('settings.ai.downloadFile', { file })}
            onClick={() => downloadText(text, file, 'application/json')}
          >
            <Download />
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('settings.copied')}
          onClick={() => {
            copy(text, t('settings.copied'));
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  );
}

/** A file the server generates with the token written into it. */
function DownloadWithToken({ path, file, token, children }: { path: string; file: string; token: string; children: ReactNode }) {
  const { t } = useTranslation();
  const download = useMutation({
    mutationFn: () => api.postFile(path, { token }),
    onSuccess: (blob) => downloadBlob(blob, file),
    onError: (e) => toast.error(e instanceof ApiError ? t(`errors.${e.code}`, { defaultValue: e.message }) : String(e)),
  });
  return (
    <Button variant="outline" size="sm" className="mt-3" disabled={download.isPending} onClick={() => download.mutate()}>
      <Download />
      {children}
    </Button>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <div className="mt-5">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <span
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
            done ? 'bg-primary text-white' : 'bg-surface-3 text-fg-muted',
          )}
        >
          {done ? <Check className="size-3" /> : n}
        </span>
        {title}
      </h3>
      <div className="mt-2 pl-7">{children}</div>
    </div>
  );
}

interface CreatedToken {
  token: string;
  name: string;
  readOnly: boolean;
}

/**
 * How to connect AI assistants (MCP), agents (Skill) and scripts (Python) to
 * SysDynLab: first an API token is created here, then the commands, settings
 * files and downloads contain it, so that they work as they are. The token is
 * shown only on this page (the server keeps a hash), so leaving it means
 * creating a new one.
 */
export function AiIntegrationSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [name, setName] = useState(() => t('settings.ai.defaultTokenName'));
  const [readOnly, setReadOnly] = useState(false);
  const create = useMutation({
    mutationFn: () => api.createApiToken(name.trim(), { readOnly }),
    onSuccess: (r) => {
      setCreated({ token: r.token, name: r.info.name, readOnly: r.info.readOnly });
      setName(t('settings.ai.defaultTokenName'));
      setReadOnly(false);
      void qc.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (e) => toast.error(e instanceof ApiError ? t(`errors.${e.code}`, { defaultValue: e.message }) : String(e)),
  });

  return (
    <section className="mt-6 rounded-2xl border border-border bg-surface p-6 shadow-card">
      <h2 className="flex items-center gap-2 font-semibold">
        <Bot className="size-4.5 text-primary" />
        {t('settings.ai.title')}
      </h2>
      <p className="mt-1 text-sm text-fg-muted">{t('settings.ai.intro')}</p>

      <Step n={1} title={t('settings.ai.step1')} done={!!created}>
        <p className="text-sm text-fg-muted">{t('settings.ai.step1Hint')}</p>
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Input className="min-w-48 flex-1" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('settings.tokenName')} aria-label={t('settings.tokenName')} />
          <label className="flex items-center gap-2 text-sm" title={t('settings.readOnlyTokenHint')}>
            <Switch checked={readOnly} onCheckedChange={setReadOnly} aria-label={t('settings.readOnlyToken')} />
            {t('settings.readOnlyToken')}
          </label>
          <Button type="submit" variant={created ? 'outline' : 'primary'} disabled={!name.trim() || create.isPending}>
            <KeyRound />
            {t('settings.createToken')}
          </Button>
        </form>
        {created && (
          <div className="mt-3 rounded-lg border border-warning bg-warning-soft p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2 font-medium">
              {t('settings.ai.tokenReady', { name: created.name })}
              {created.readOnly && <Badge>{t('settings.readOnlyBadge')}</Badge>}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 font-mono text-xs">{created.token}</code>
              <Button size="sm" variant="outline" onClick={() => copy(created.token, t('settings.copied'))} aria-label={t('settings.copied')}>
                <Copy />
              </Button>
            </div>
          </div>
        )}
      </Step>

      <Step n={2} title={t('settings.ai.step2')}>
        {created ? (
          <Connect token={created.token} />
        ) : (
          <div className="rounded-lg border border-dashed border-border p-4 text-sm text-fg-muted" data-testid="ai-needs-token">
            {t('settings.ai.needToken')}
          </div>
        )}
      </Step>

      <p className="mt-5 text-xs text-fg-subtle">{t('settings.ai.webConnectors')}</p>
      <p className="mt-1 text-xs text-fg-subtle">{t('settings.ai.docs')}</p>
    </section>
  );
}

/** The commands, settings files and downloads for each tool, with `token` in them. */
function Connect({ token }: { token: string }) {
  const { t } = useTranslation();
  const origin = window.location.origin;
  const mcpUrl = `${origin}/api/mcp`;

  const claudeCode = `claude mcp add --transport http sysdynlab ${mcpUrl} \\\n  --header "Authorization: Bearer ${token}"`;
  const claudeDesktop = JSON.stringify(
    {
      mcpServers: {
        sysdynlab: {
          command: 'npx',
          args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${SYSDYNLAB_AUTH}'],
          env: { SYSDYNLAB_AUTH: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
  const generic = JSON.stringify({ mcpServers: { sysdynlab: { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  const vscode = JSON.stringify({ servers: { sysdynlab: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  const python = `from sysdynlab import Client   # sysdynlab.py next to your script (URL and token are in it)

sdl = Client()
project = sdl.create_project("Bathtub")
sdl.edit(project, [
    {"op": "addVariable", "name": "Water", "kind": "stock", "initial": "50"},
    {"op": "addVariable", "name": "outflow", "from": "Water", "equation": "Water / 4"},
])
print(sdl.simulate(project)["series"]["Water"][-1])`;

  return (
    <div data-testid="ai-connect">
      <p className="text-xs text-fg-muted">{t('settings.ai.tokenFilledIn')}</p>
      <div className="mt-3 text-xs font-medium text-fg-muted">{t('settings.ai.endpoint')}</div>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-xs">{mcpUrl}</code>
        <Button size="sm" variant="outline" onClick={() => copy(mcpUrl, t('settings.copied'))} aria-label={t('settings.copied')}>
          <Copy />
        </Button>
      </div>

      <Tabs defaultValue="claude-code" className="mt-3">
        <TabsList className="flex-wrap rounded-lg bg-surface-2 p-0.5">
          <TabsTrigger value="claude-code">Claude Code</TabsTrigger>
          <TabsTrigger value="claude-desktop">Claude Desktop</TabsTrigger>
          <TabsTrigger value="other">Cursor / VS Code</TabsTrigger>
          <TabsTrigger value="skill">Skill</TabsTrigger>
          <TabsTrigger value="python">Python</TabsTrigger>
        </TabsList>
        <TabsContent value="claude-code" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.claudeCode')}</p>
          <Snippet text={claudeCode} />
        </TabsContent>
        <TabsContent value="claude-desktop" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.claudeDesktop')}</p>
          <Snippet text={claudeDesktop} file="claude_desktop_config.json" />
        </TabsContent>
        <TabsContent value="other" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.generic')}</p>
          <Snippet text={generic} file="mcp.json" />
          <p className="mt-3 text-fg-muted">{t('settings.ai.vscode')}</p>
          <Snippet text={vscode} file="mcp.json" />
        </TabsContent>
        <TabsContent value="skill" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.skillIntro')}</p>
          <DownloadWithToken path="/integrations/skill.zip" file="sysdynlab-skill.zip" token={token}>
            {t('settings.ai.skillDownload')}
          </DownloadWithToken>
          <p className="mt-3 text-fg-muted">{t('settings.ai.skillInstall')}</p>
          <Snippet text="unzip sysdynlab-skill.zip -d ~/.claude/skills/" />
        </TabsContent>
        <TabsContent value="python" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.pythonIntro')}</p>
          <DownloadWithToken path="/integrations/sysdynlab.py" file="sysdynlab.py" token={token}>
            {t('settings.ai.pythonDownload')}
          </DownloadWithToken>
          <Snippet text={python} />
          <p className="mt-3 text-fg-muted">{t('settings.ai.notebookHint')}</p>
        </TabsContent>
      </Tabs>
    </div>
  );
}
