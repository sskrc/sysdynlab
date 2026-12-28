import { listFunctions } from '@sysdynlab/engine';
import { OP_NAMES, opSchemas } from '@sysdynlab/edit';
import { z } from 'zod';
import { createZip } from '../lib/zip';
import { MODELING_GUIDE } from './guide';
import { pythonClient } from './pythonClient';

/**
 * The SysDynLab Agent Skill: a folder with SKILL.md, a reference of the
 * editing operations and functions, and the Python client, for AI agents that
 * run commands (Claude Code, Claude apps with code execution, other agents
 * that read SKILL.md). Generated for this server's URL and, when downloaded
 * from the settings page, with the user's API token in the script.
 */

/** The API token written into the skill's script. */
export interface SkillKey {
  token: string;
  readOnly: boolean;
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  items?: JsonSchema | JsonSchema[];
  prefixItems?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  description?: string;
  additionalProperties?: unknown;
};

function typeOf(s: JsonSchema): string {
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  const alts = s.anyOf ?? s.oneOf;
  if (alts) return alts.map(typeOf).join(' | ');
  if (s.prefixItems) return `[${s.prefixItems.map(typeOf).join(', ')}]`;
  if (s.type === 'array') return `${s.items && !Array.isArray(s.items) ? typeOf(s.items) : 'value'}[]`;
  if (s.type === 'object') {
    if (s.properties) return `{${Object.keys(s.properties).join(', ')}}`;
    return 'object';
  }
  if (Array.isArray(s.type)) return s.type.join(' | ');
  return s.type ?? 'value';
}

/** The description of a field (nullable fields keep it on the non-null alternative). */
function describe(s: JsonSchema): string {
  return s.description ?? (s.anyOf ?? s.oneOf ?? []).map((a) => a.description).find(Boolean) ?? '';
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function operationsReference(): string {
  const parts = [
    '# Editing operations',
    '',
    'Send them as `{"ops": [...]}` to `POST /api/projects/<id>/edit` (or `python3 scripts/sysdynlab.py edit <project> ops.json`). Options: `"dryRun": true` only checks; `"links": "sync" | "add" | "none"` controls the automatic arrows.',
    '',
  ];
  for (const name of OP_NAMES) {
    const schema = z.toJSONSchema(opSchemas[name], { io: 'input', unrepresentable: 'any' }) as JsonSchema;
    parts.push(`## ${name}`, '');
    if (schema.description) parts.push(schema.description, '');
    const required = new Set(schema.required ?? []);
    const rows = Object.entries(schema.properties ?? {}).filter(([k]) => k !== 'op');
    if (rows.length) {
      parts.push('| field | type | description |', '|---|---|---|');
      for (const [k, p] of rows) {
        parts.push(`| ${required.has(k) ? `**${k}**` : k} | ${cell(typeOf(p))} | ${cell(describe(p))} |`);
      }
      parts.push('');
    }
  }
  parts.push('**Bold** fields are required.', '');
  return parts.join('\n');
}

export function functionsReference(): string {
  const parts = ['# Functions', '', 'Functions that can be used in equations (Vensim syntax).', ''];
  const byCat = new Map<string, ReturnType<typeof listFunctions>>();
  for (const f of listFunctions()) {
    if (!byCat.has(f.category)) byCat.set(f.category, []);
    byCat.get(f.category)!.push(f);
  }
  for (const [cat, fns] of byCat) {
    parts.push(`## ${cat}`, '');
    for (const f of fns) parts.push(`- \`${f.signature}\` — ${f.description.en}`);
    parts.push('');
  }
  return parts.join('\n');
}

function setupSection(key?: SkillKey): string {
  if (!key) {
    return `The script needs the user's API token (created in SysDynLab under *Account settings ▸ AI assistants & scripts*): the environment variable \`SYSDYNLAB_TOKEN\`, or the file \`~/.config/sysdynlab/token\`. If neither exists, ask the user to create a token and store it there; never print a token.`;
  }
  const readOnly = key.readOnly
    ? ' The token is read-only: reading and simulating work, commands that change something (create, edit, import, restore, add-cell, set-cell, run) fail with 403. Ask the user for a token that may change data if they want changes.'
    : '';
  return `\`scripts/sysdynlab.py\` contains the user's API token (it was downloaded with it), so the commands work as they are.${readOnly} Never print the token or show the script's \`DEFAULT_TOKEN\`, and do not copy this folder elsewhere. \`SYSDYNLAB_TOKEN\` overrides the token. If the server answers 401, the token was deleted: ask the user to download the skill again.`;
}

export function skillMarkdown(publicUrl: string, key?: SkillKey): string {
  return `---
name: sysdynlab
description: Build, edit, inspect and simulate system dynamics (stock-and-flow, Vensim-style) models in the user's SysDynLab projects at ${publicUrl}. Use when the user asks to create or change a model, add stocks, flows or variables, run or compare simulations, or analyse feedback loops in SysDynLab.
---

# SysDynLab

SysDynLab (${publicUrl}) is a collaborative, Vensim-compatible system dynamics modeling environment. Everything here goes through its REST API with \`scripts/sysdynlab.py\` (Python 3, standard library only). Changes appear live in the browser of everybody who has the project open.

## Setup

${setupSection(key)} \`SYSDYNLAB_URL\` overrides the server (default ${publicUrl}).

## Commands

\`\`\`bash
python3 scripts/sysdynlab.py context                       # what the user has open: project, view (sheet) or notebook, selection
python3 scripts/sysdynlab.py projects                      # id, role, name
python3 scripts/sysdynlab.py create "Name" [--mdl file.mdl] # prints the id and the editor URL
python3 scripts/sysdynlab.py summary <project>             # variables, settings, problems (JSON)
python3 scripts/sysdynlab.py edit <project> ops.json [--dry-run]   # or '-' to read the operations from stdin
python3 scripts/sysdynlab.py simulate <project> [--vars "A,B"] [--set "contact rate=8"] [--csv]
python3 scripts/sysdynlab.py export <project> -o model.mdl
python3 scripts/sysdynlab.py snapshots <project>  |  restore <project> <snapshot id>
python3 scripts/sysdynlab.py notebooks <project>            # Python notebooks of the project
python3 scripts/sysdynlab.py notebook <project> <notebook>  # cells with their last outputs
python3 scripts/sysdynlab.py add-cell <project> <notebook> --file cell.py [--run] [--new]   # or the code as an argument / '-' for stdin
python3 scripts/sysdynlab.py set-cell <project> <notebook> <cell id> --file cell.py
python3 scripts/sysdynlab.py run <project> <notebook> [--cells id1,id2]   # prints outputs, saves plots as PNG files
\`\`\`

\`<project>\` is an id, the editor URL (${publicUrl}/p/<id>), the exact name, or \`.\` for the project the user has open in SysDynLab. \`<notebook>\` is an id, a name, or \`.\` for the notebook they have open. In Python: \`from sysdynlab import Client\` (see the docstring of the script).

## What the user has open

The user usually has SysDynLab open and talks about what they see: "this model", "this sheet", "the selected variable". \`context\` reports the project they have open, the view (diagram sheet) or notebook shown, and the selected variables. Work on that project (\`.\`), not on another one with a similar name; \`edit\` draws new variables in the view the user is looking at. Create projects or notebooks (\`add-cell --new\`) only when the user asks for a new one. If nothing is open and the user names no project, ask which one they mean.

## Workflow

1. \`context\`, then \`summary\` the project to see its variables, units and problems.
2. Write the operations to a JSON file and \`edit\` (use \`--dry-run\` first for large changes). The output contains \`diagnosis\` (errors and warnings of the resulting model): fix every error with further operations.
3. \`simulate\` and check that the behaviour is plausible; report the results and the editor URL to the user.

Example (\`ops.json\`):

\`\`\`json
[
  {"op": "setSettings", "finalTime": 100, "timeUnits": "Day"},
  {"op": "addVariable", "name": "Susceptible", "kind": "stock", "initial": "990", "units": "people"},
  {"op": "addVariable", "name": "Infected", "kind": "stock", "initial": "10", "units": "people"},
  {"op": "addVariable", "name": "infection", "kind": "flow", "from": "Susceptible", "to": "Infected",
   "equation": "contact rate * Susceptible * Infected / (Susceptible + Infected)", "units": "people/Day"},
  {"op": "addVariable", "name": "contact rate", "equation": "0.3", "units": "1/Day", "range": {"min": 0, "max": 1, "step": 0.01}}
]
\`\`\`

All operations and their fields: [reference/operations.md](reference/operations.md). Functions for equations: [reference/functions.md](reference/functions.md).

## Python notebooks

Projects have Jupyter-like notebooks. Their Python runs **in the user's browser** (Pyodide), not on the server: \`add-cell --run\` and \`run\` work while the user has the project open in SysDynLab (same account) — otherwise ask them to open the editor URL. The cells run as if the user pressed Run; everybody sees the outputs. \`run\` prints the text output of each cell and saves plots as PNG files (\`image: <path>\` lines; look at them to judge the result). It stops at the first cell that fails: read the traceback, fix the cell with \`set-cell\` and run it again. The first run starts Python in the browser, which can take a minute.

In notebook code, \`import sysdynlab as sdl\` is the open model:

- \`sdl.simulate({"constant": value}, final_time=…)\` → pandas DataFrame (fast, SysDynLab's engine); \`sdl.results()\` → the run shown in the editor
- \`sdl.variables()\`, \`sdl.constants()\`, \`sdl.summary()\`, \`sdl.check()\` (problems of the model)
- \`sdl.pysd_model()\` → the model translated with PySD; \`sdl.add_run(df, "name")\` shows a DataFrame in the editor's graphs
- \`sdl.edit([...operations...])\`, \`sdl.add_stock\`, \`sdl.add_flow(name, equation, source=…, to=…)\`, \`sdl.add_constant\`, \`sdl.set_equation\` change the model (undoable in the editor)
- numpy, pandas, scipy and matplotlib are available (\`%pip install\` adds pure-Python packages); plots are shown with matplotlib as usual.

${MODELING_GUIDE}
`;
}

export function skillFiles(publicUrl: string, key?: SkillKey): { path: string; data: string; mode?: number }[] {
  return [
    { path: 'sysdynlab/SKILL.md', data: skillMarkdown(publicUrl, key) },
    // with a token in it, only its owner may read the script
    { path: 'sysdynlab/scripts/sysdynlab.py', data: pythonClient(publicUrl, key?.token), mode: key ? 0o700 : 0o755 },
    { path: 'sysdynlab/reference/operations.md', data: operationsReference() },
    { path: 'sysdynlab/reference/functions.md', data: functionsReference() },
  ];
}

export function skillZip(publicUrl: string, key?: SkillKey): Buffer {
  return createZip(skillFiles(publicUrl, key));
}
