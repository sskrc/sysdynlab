import type { Model, Variable } from '@sysdynlab/model';
import type { SysDynLabPlugin } from '../registry';

function definition(v: Variable): string {
  if (v.kind === 'stock') return `INTEG(${v.equation || '0'}, ${v.initial || '?'})`;
  if (v.kind === 'lookup' || v.kind === 'data') {
    return (v.lookup?.points ?? []).map(([x, y]) => `(${x}, ${y})`).join(', ');
  }
  if (v.lookup) return `WITH LOOKUP(${v.equation}, ${(v.lookup.points ?? []).map(([x, y]) => `(${x}, ${y})`).join(', ')})`;
  return v.equation;
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Exports the model's equations as a Markdown document (example plugin). */
export function modelToMarkdown(model: Model, title: string): string {
  const s = model.settings;
  const lines = [
    `# ${title}`,
    '',
    model.info.description ?? '',
    '',
    `Simulation: ${s.initialTime} – ${s.finalTime} ${s.timeUnits}, dt = ${s.timeStep}, ${s.method.toUpperCase()}`,
    '',
    '| Variable | Kind | Definition | Units | Documentation |',
    '|---|---|---|---|---|',
  ];
  const vars = Object.values(model.variables).sort((a, b) => a.name.localeCompare(b.name));
  for (const v of vars) {
    const name = v.subscripts?.length ? `${v.name}[${v.subscripts.join(',')}]` : v.name;
    lines.push(`| ${esc(name)} | ${v.kind} | \`${esc(definition(v))}\` | ${esc(v.units ?? '')} | ${esc(v.doc ?? '')} |`);
  }
  const dims = Object.values(model.dimensions);
  if (dims.length) {
    lines.push('', '## Subscripts', '');
    for (const d of dims) lines.push(`- **${d.name}**: ${d.elements.join(', ')}`);
  }
  return lines.join('\n') + '\n';
}

export const markdownDocPlugin: SysDynLabPlugin = {
  id: 'builtin.markdown-doc',
  name: 'Markdown documentation',
  exporters: [
    {
      id: 'markdown-doc',
      label: { en: 'Equation documentation (.md)', ja: '式のドキュメント (.md)' },
      extension: 'md',
      mime: 'text/markdown',
      export: (model, ctx) => modelToMarkdown(model, ctx.projectName),
    },
  ],
};
