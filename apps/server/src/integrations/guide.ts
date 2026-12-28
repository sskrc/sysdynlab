/**
 * How to build models with SysDynLab's editing operations, for AI assistants.
 * Used as the MCP server's instructions (../mcp) and in the downloadable
 * Agent Skill (./skill.ts), so that both teach the same thing.
 */

export const MODELING_GUIDE = `## Variables

- **stock** (level): \`initial\` is the initial value. Its \`equation\` is the net rate; it is filled in automatically from the flows connected to the stock (inflows +, outflows -), so normally leave it out.
- **flow** (rate): drawn as a valve on a pipe. \`from\` is the stock it drains, \`to\` the stock it fills; omit an end for a cloud (outside the model boundary). \`equation\` is the rate per time unit.
- **aux** (auxiliary): \`equation\` is its value. A plain number makes a constant (it gets a slider; give \`range\` {min, max, step}).
- **lookup**: a graphical function with \`lookup.points\` [[x, y], ...]; use it in equations like \`effect of crowding(density)\`.
- **data**: a time series in \`lookup.points\` [[time, value], ...].

Names are unique, case-insensitive, and spaces and underscores are the same ("birth rate" = "Birth_Rate"). Names with characters such as + - * / ( ) need double quotes in equations.

## Equations (Vensim syntax)

- Operators: + - * / ^, comparisons = <> < > <= >=, logic :AND: :OR: :NOT:.
- Built-in variables: Time, TIME STEP, INITIAL TIME, FINAL TIME.
- Frequently used functions: IF THEN ELSE(cond, a, b), MIN(a, b), MAX(a, b), ABS, EXP, LN, SQRT, XIDZ(a, b, x if b=0), ZIDZ(a, b), STEP(height, time), PULSE(start, width), RAMP(slope, start, end), SMOOTH(input, time), SMOOTH3, DELAY1(input, time), DELAY3, DELAY FIXED(input, time, initial), TREND, FORECAST, RANDOM UNIFORM(min, max, seed), RANDOM NORMAL(min, max, mean, sd, seed), SUM(x[dim!]). The complete list with signatures: list_functions.
- A table applied to an input (Vensim "WITH LOOKUP"): an aux with \`equation\` = the input and \`lookup.points\`.
- Give units to every variable ("people", "people/Month", "1/Month", "dmnl" for dimensionless). The time unit is the model setting \`timeUnits\`. Unit problems are reported as warnings.
- Subscripts (arrays): addDimension {name: "region", elements: ["north", "south"]}, then variables with \`subscripts: ["region"]\`; equations such as \`pop[region] * rate[region]\`, \`SUM(pop[region!])\`; per-element values with \`elementEquations\`.

## Editing operations

Operations are applied in order and all-or-nothing: if one is invalid, nothing changes and the error names it (\`ops[3] (addVariable): ...\`). Equations may refer to variables added later in the same batch.

- addVariable {name, kind, equation, initial, units, doc, from, to, range, lookup, subscripts}
- updateVariable {name, equation?, initial?, units?, doc?, kind?, ...} (\`null\` removes a field)
- renameVariable {name, newName} — every reference is renamed too
- deleteVariable {name}
- connectFlow {name, from?, to?} — moves the ends of a flow's pipe (null = cloud)
- addLink {from, to, polarity: "+" | "-"} / deleteLink {from, to} — causal arrows
- moveVariable {name, x, y}, addComment {text, shape: "loop-cw" | "loop-ccw" | "box"}, addGraph {series: [...]}
- setSettings {initialTime, finalTime, timeStep, saveStep, timeUnits, method: "euler" | "rk2" | "rk4"}
- addView / renameView / deleteView, addDimension / updateDimension / deleteDimension, setScenario {name, overrides} / deleteScenario, setInfo {description}

The diagram is kept tidy automatically: new variables are placed next to related ones (give x/y only to override), and the arrows each equation needs are drawn (and removed when the equation stops using a variable). Use addLink with a polarity to annotate the arrows of a causal loop diagram, and addComment with shape loop-cw/loop-ccw and text such as "R1" or "B1" to mark feedback loops.

## Good practice

1. Read the model first (its summary) and reuse the existing names, units and style.
2. Build in this order: stocks, flows between them, then auxiliaries and constants. Put several operations in one request.
3. Check the \`diagnosis\` returned after every edit and fix all errors; then simulate and look at the behaviour (e.g. a stock that becomes negative or explodes usually means a wrong sign or unit).
4. Prefer small, understandable structures; document assumptions in \`doc\`.
5. The user sees the changes live in the editor. Before larger edits a snapshot of the previous state is saved automatically ("Before AI assistant edits ..."), so changes can be undone with restore_snapshot.`;

export function mcpInstructions(publicUrl: string): string {
  return `SysDynLab (${publicUrl}) is a collaborative, Vensim-compatible system dynamics modeling environment. These tools read, build, edit and simulate the user's stock-and-flow models (projects).

The user normally has SysDynLab open next to you and talks about what they see there. get_current_context tells which project they have open, which view (diagram sheet) or notebook is shown and which variables are selected. Tools that take \`project\` use that project when it is left out, notebook tools use the notebook that is open, and edit_model draws new variables in the view the user is looking at. So "this model", "this sheet" or "the selected variable" mean what get_current_context reports: do not pick another project because of a similar name, and create projects (create_project) or notebooks (create: true) only when the user asks for a new one. If the user has no project open and does not name one, ask which one they mean.

Typical workflow: get_current_context -> get_model -> edit_model -> simulate -> report to the user, with the project's url so they can open it. Projects can also be given by id, URL or exact name (list_projects).

Notebooks of a project hold Python code (Jupyter-like; numpy, pandas, scipy, matplotlib, PySD). It runs in the user's browser: add_notebook_cells (with run: true) and run_notebook_cells work while the user has the project open in SysDynLab, and return the text outputs and the plots as images. On an error, fix the cell with update_notebook_cell and run it again. In the code, \`import sysdynlab as sdl\` is the open model: sdl.simulate({"constant": value}) and sdl.results() give pandas DataFrames, sdl.variables(), sdl.constants(), sdl.check(), sdl.pysd_model(), sdl.add_run(df, "name") (shows a DataFrame in the editor's graphs), and sdl.edit([...operations...]) / sdl.add_stock(...) change the model.

${MODELING_GUIDE}`;
}
