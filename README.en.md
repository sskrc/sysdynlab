# SysDynLab

[![CI](https://github.com/sskrc/sysdynlab/actions/workflows/ci.yml/badge.svg)](https://github.com/sskrc/sysdynlab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

English | [日本語](README.md)

System dynamics modeling and simulation in the browser. Teams edit stock & flow and causal loop diagrams
together, and Vensim `.mdl` files can be opened and written. Run it on your own server, or embed just the
editor in another web application.

![Editor](docs/images/editor-en.png)

| Live Tuning (Japanese UI) | Loop analysis (dark mode) |
|---|---|
| ![Live Tuning](docs/images/live-tuning-ja.png) | ![Loops](docs/images/loops-dark.png) |

## Features

- **Modeling:** stock & flow and causal loop diagrams, curved arrows with polarity, shadow variables, multiple views,
  equation editor with completion and live errors, graphical lookups, data variables, subscripts, units.
- **Simulation & analysis:** Euler/RK2/RK4 with Vensim's builtin functions (delays, smooths, pulses, random, arrays),
  automatic re-simulation in a Web Worker, **Live Tuning** sliders (like Vensim's SyntheSim), graphs/tables/causes strips, live graphs and tables
  (incl. phase plots) placed on the diagram, saved runs and shared
  scenarios, causes/uses trees, loop detection with highlighting, units check, **Monte Carlo sensitivity** and
  **optimization/calibration**.
- **Python notebooks:** Jupyter-like notebooks in each project, running Python in the browser (Pyodide):
  `sdl.pysd_model()` translates the current model with [PySD](https://pysd.readthedocs.io), `sdl.results()` / `sdl.simulate()`
  give SysDynLab's results as pandas DataFrames, and `sdl.add_run()` / `sdl.set_constant()` send results and changes back
  to the editor. IPython-compatible (magics, help, completion, matplotlib), collaborative cells with shared outputs,
  `.ipynb` import/export.
- **AI assistants & scripts:** an **MCP server** (`/api/mcp`) lets AI assistants (Claude Code, Claude Desktop, Cursor,
  VS Code, …) read, build, edit and simulate models, live in front of the user; a name-based **editing API**
  (`POST /api/projects/:id/edit`) with automatic diagram layout and arrows; a downloadable **Agent Skill** and a
  dependency-free **Python client** (the settings page creates a token first and puts it into the commands, config
  files and downloads); notebooks edit the open model with `sdl.add_stock()`, `sdl.edit([...])`, …
  (undoable). Read-only API tokens.
- **Built-in AI assistant (optional):** with an [AI-Router](https://github.com/sskrc/ai-router) configured, the editor's
  "AI" tab answers questions about the open model and edits it on request (every change can be undone), and equations
  are predicted while you type (grey text, Tab accepts). See *AI features* in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **Collaboration:** real-time co-editing (Yjs) with live cursors and selections, shared Live Tuning slider values
  (with who is moving them; private values on request), a project list that updates live over Server-Sent Events
  (projects shared with you appear right away, with a notification), accounts, OIDC login
  (**Google via Authentik**), editor/viewer roles, invitation links, version history.
- **Compatibility:** Vensim `.mdl` import/export (including graphs, tables and sliders placed on the sketch and custom graphs); of the 153 Vensim models of [SDXorg/test-models](https://github.com/SDXorg/test-models), 125 match Vensim's output within 0.1 % (the other 28 use [unsupported features](#not-supported)).
- **i18n & extensibility:** English/Japanese UI, light/dark theme, plugin registry and REST API.
- **Phones and tablets:** on a small screen the diagram fills the screen, the tools move to the bottom and the panels
  become sheets that slide up (in from the right on a phone on its side) one at a time; pinch to zoom, hold a finger for the context menu, double-tap to rename.
- **Embedding:** the editor without the server (`embed.html`, released as `sysdynlab-embed.tar.gz` for every tag) runs in
  a frame of another application, which sends and stores the `.mdl` file over `postMessage` ([docs/EMBEDDING.md](docs/EMBEDDING.md)).

## Try it

Needs Node.js 20 or later and pnpm 9 or later (no Docker: the database is an embedded PGlite).

```bash
pnpm install
pnpm dev          # API server (:4000) and web app (:5173)
```

Open http://localhost:5173, sign up, and start from a template or import a `.mdl` file. When the browser is on
another machine (VS Code port forwarding, SSH), use `pnpm dev:remote`: it serves the optimized, compressed build
and rebuilds on changes (reload to see them).

## Production

```bash
cd deploy
cp .env.example .env              # change every secret
docker compose up -d --build      # app + PostgreSQL
```

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for reverse proxies, login with Authentik or Google, and the AI features.

## Tests

```bash
pnpm test         # unit tests of every package
pnpm typecheck
pnpm e2e          # browser tests (uses the installed Google Chrome)

# compatibility with Vensim's output (optional: fetch the models first)
git clone --depth 1 https://github.com/SDXorg/test-models fixtures-external/test-models
pnpm test:compat
```

## Not supported

External data functions (GET XLS DATA, …), macros, ALLOCATE / VECTOR / matrix functions and Reality Check
(importing shows a warning). Details: [packages/engine/README.md](packages/engine/README.md).

## Documentation

| Document | |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | development, Docker Compose, login, AI features, environment variables |
| [docs/EMBEDDING.md](docs/EMBEDDING.md) | the editor inside another application, protocol `sdl-embed/1` |
| [docs/EXTENDING.md](docs/EXTENDING.md) | functions, plugins, REST API, MCP, Agent Skill |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | how it is built |
| [CHANGELOG.md](CHANGELOG.md) | changes |
| [SECURITY.md](SECURITY.md) | reporting a vulnerability, checks before going public |

## License and trademarks

[MIT License](LICENSE). The licenses of the bundled libraries are in `LICENSES.txt` of every build.

Vensim and SyntheSim are trademarks of Ventana Systems, Inc. SysDynLab is an independent project, not affiliated
with, endorsed or sponsored by Ventana Systems, Inc.; the names are used only to describe compatibility.
