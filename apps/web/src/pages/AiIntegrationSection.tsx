import { Bot, Check, Copy, Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button, buttonClass } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

function copy(text: string, done: string) {
  void navigator.clipboard?.writeText(text);
  toast.success(done);
}

/** A copyable snippet. */
function Snippet({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative mt-2">
      <pre className="scrollbar-thin overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 pr-10 font-mono text-[11.5px] leading-relaxed whitespace-pre">
        {text}
      </pre>
      <Button
        size="icon-sm"
        variant="ghost"
        className="absolute top-1.5 right-1.5"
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
  );
}

/**
 * How to connect AI assistants (MCP), agents (Skill) and scripts (Python)
 * to WebVensim. `token` is a token created just now on this page: the
 * snippets then contain it, otherwise a placeholder.
 */
export function AiIntegrationSection({ token }: { token: string | null }) {
  const { t } = useTranslation();
  const origin = window.location.origin;
  const mcpUrl = `${origin}/api/mcp`;
  const tok = token ?? '<TOKEN>';

  const claudeCode = `claude mcp add --transport http webvensim ${mcpUrl} \\\n  --header "Authorization: Bearer ${tok}"`;
  const claudeDesktop = JSON.stringify(
    {
      mcpServers: {
        webvensim: {
          command: 'npx',
          args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${WEBVENSIM_AUTH}'],
          env: { WEBVENSIM_AUTH: `Bearer ${tok}` },
        },
      },
    },
    null,
    2,
  );
  const generic = JSON.stringify({ mcpServers: { webvensim: { url: mcpUrl, headers: { Authorization: `Bearer ${tok}` } } } }, null, 2);
  const vscode = JSON.stringify({ servers: { webvensim: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${tok}` } } } }, null, 2);
  const python = `from webvensim import Client   # webvensim.py next to your script

wv = Client("${origin}", "${tok}")
project = wv.create_project("Bathtub")
wv.edit(project, [
    {"op": "addVariable", "name": "Water", "kind": "stock", "initial": "50"},
    {"op": "addVariable", "name": "outflow", "from": "Water", "equation": "Water / 4"},
])
print(wv.simulate(project)["series"]["Water"][-1])`;

  return (
    <section className="mt-6 rounded-2xl border border-border bg-surface p-6 shadow-card">
      <h2 className="flex items-center gap-2 font-semibold">
        <Bot className="size-4.5 text-primary" />
        {t('settings.ai.title')}
      </h2>
      <p className="mt-1 text-sm text-fg-muted">{t('settings.ai.intro')}</p>

      <div className="mt-4 text-xs font-medium text-fg-muted">{t('settings.ai.endpoint')}</div>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-xs">{mcpUrl}</code>
        <Button size="sm" variant="outline" onClick={() => copy(mcpUrl, t('settings.copied'))} aria-label={t('settings.copied')}>
          <Copy />
        </Button>
      </div>
      <p className="mt-2 text-xs text-fg-muted">{token ? t('settings.ai.tokenPlaceholder') : t('settings.ai.tokenMissing')}</p>

      <Tabs defaultValue="claude-code" className="mt-3">
        <TabsList className="rounded-lg bg-surface-2 p-0.5">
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
          <Snippet text={claudeDesktop} />
        </TabsContent>
        <TabsContent value="other" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.generic')}</p>
          <Snippet text={generic} />
          <p className="mt-3 text-fg-muted">{t('settings.ai.vscode')}</p>
          <Snippet text={vscode} />
        </TabsContent>
        <TabsContent value="skill" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.skillIntro')}</p>
          <a href="/api/integrations/skill.zip" download className={buttonClass('outline', 'sm', 'mt-3')}>
            <Download />
            {t('settings.ai.skillDownload')}
          </a>
          <p className="mt-3 text-fg-muted">{t('settings.ai.skillInstall')}</p>
          <Snippet text={`unzip webvensim-skill.zip -d ~/.claude/skills/\nexport WEBVENSIM_TOKEN=${tok}`} />
        </TabsContent>
        <TabsContent value="python" className="mt-3 text-sm">
          <p className="text-fg-muted">{t('settings.ai.pythonIntro')}</p>
          <a href="/api/integrations/webvensim.py" download className={buttonClass('outline', 'sm', 'mt-3')}>
            <Download />
            {t('settings.ai.pythonDownload')}
          </a>
          <Snippet text={python} />
          <p className="mt-3 text-fg-muted">{t('settings.ai.notebookHint')}</p>
        </TabsContent>
      </Tabs>
      <p className="mt-4 text-xs text-fg-subtle">{t('settings.ai.webConnectors')}</p>
      <p className="mt-1 text-xs text-fg-subtle">{t('settings.ai.docs')}</p>
    </section>
  );
}
