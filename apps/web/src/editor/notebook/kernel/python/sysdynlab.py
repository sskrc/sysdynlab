"""
sysdynlab — the model that is open in the SysDynLab editor, from Python.

Every notebook starts with ``import sysdynlab as sdl``. The functions always
see the current state of the (shared) model, so edits in the diagram are
picked up by the next call.

    model = sdl.pysd_model()        # translate the current model with PySD
    run = model.run()              # pandas DataFrame
    sdl.results()                   # what SysDynLab simulated (incl. Live Tuning sliders)
    sdl.simulate({"contact rate": 8})   # fast re-run with SysDynLab's engine
    sdl.add_run(run, "PySD")        # show a DataFrame as a run in SysDynLab's graphs
    sdl.set_constant("contact rate", 8) # change the model for everybody

Building and changing the model (for everybody; Ctrl+Z in the editor undoes it):

    sdl.add_stock("Population", initial=1000, units="people")
    sdl.add_flow("births", "Population * birth rate", to="Population", units="people/Year")
    sdl.add_constant("birth rate", 0.03, units="1/Year")
    sdl.set_equation("births", "Population * birth rate * crowding")
    sdl.edit([{"op": "renameVariable", "name": "births", "newName": "births per year"}])
    sdl.check()                     # problems of the model (DataFrame)
"""

import hashlib
import json
import os

import _sdl_bridge as _bridge

__all__ = [
    "project_name",
    "mdl",
    "save_mdl",
    "model_json",
    "variables",
    "constants",
    "results",
    "simulate",
    "pysd_model",
    "set_constant",
    "add_run",
    "edit",
    "add_stock",
    "add_flow",
    "add_aux",
    "add_constant",
    "add_lookup",
    "set_equation",
    "update_variable",
    "rename_variable",
    "delete_variable",
    "add_link",
    "delete_link",
    "set_settings",
    "check",
    "summary",
]

_WORK_DIR = "/home/pyodide/.sysdynlab"


def _call(fn, *args, error=ValueError):
    """Calls a bridge function; JavaScript errors become Python exceptions with a clean message."""
    try:
        return fn(*args)
    except Exception as e:
        if type(e).__name__ != "JsException":
            raise
        message = str(e)
        for prefix in ("Error: ", "TypeError: ", "EditError: "):
            if message.startswith(prefix):
                message = message[len(prefix) :]
        raise error(message) from None


def project_name() -> str:
    """Name of the SysDynLab project."""
    return json.loads(_bridge.info())["projectName"]


def mdl() -> str:
    """The current model as Vensim .mdl text."""
    return _call(_bridge.mdl, error=RuntimeError)


def save_mdl(path: str = "model.mdl") -> str:
    """Writes the current model to a Vensim .mdl file (e.g. for ``pysd.read_vensim``). Returns the path."""
    with open(path, "w", encoding="utf-8") as f:
        f.write(mdl())
    return os.path.abspath(path)


def model_json() -> dict:
    """The current model in SysDynLab's JSON format (variables, views, settings, ...)."""
    return json.loads(_call(_bridge.model_json, error=RuntimeError))


def _frame(data):
    """Bridge result {columns, time, values (column-major), error} -> DataFrame indexed by time."""
    import numpy as np
    import pandas as pd

    keys = list(data.columns.to_py())
    time = np.frombuffer(data.time.to_py(), dtype=np.float64).copy()
    values = np.frombuffer(data.values.to_py(), dtype=np.float64)
    columns = values.reshape(len(keys), len(time)).T if keys else np.empty((len(time), 0))
    df = pd.DataFrame(columns, index=pd.Index(time, name="time"), columns=keys)
    error = getattr(data, "error", None)
    if error:
        import warnings

        warnings.warn(f"Simulation stopped: {error}", RuntimeWarning, stacklevel=3)
    return df


def variables():
    """All variables of the model as a DataFrame (name, kind, equation, initial, units, doc)."""
    import pandas as pd

    rows = json.loads(_call(_bridge.variables, error=RuntimeError))
    df = pd.DataFrame(rows, columns=["name", "kind", "equation", "initial", "units", "doc", "subscripts"])
    return df.set_index("name")


def constants():
    """Constants that can be changed (Live Tuning / ``simulate(params)``) and their model values, as a Series."""
    import pandas as pd

    rows = json.loads(_call(_bridge.constants, error=RuntimeError))
    return pd.Series({r["key"]: r["value"] for r in rows}, name="value", dtype="float64")


def results():
    """The run SysDynLab shows right now (including Live Tuning slider values) as a DataFrame, or None."""
    data = _bridge.results()
    if data is None:
        return None
    return _frame(data)


def simulate(params=None, *, initial_time=None, final_time=None, time_step=None, saveper=None, method=None, return_columns=None):
    """
    Simulates the current model with SysDynLab's engine (much faster than PySD) and returns a DataFrame.

    params: {constant name: value} overrides, like PySD's ``model.run(params=...)``.
    method: "euler", "rk2" or "rk4".
    """
    settings = {}
    if initial_time is not None:
        settings["initialTime"] = float(initial_time)
    if final_time is not None:
        settings["finalTime"] = float(final_time)
    if time_step is not None:
        settings["timeStep"] = float(time_step)
    if saveper is not None:
        settings["saveStep"] = float(saveper)
    if method is not None:
        settings["method"] = str(method).lower()
    overrides = {str(k): float(v) for k, v in (params or {}).items()}
    df = _frame(_call(_bridge.simulate, json.dumps(overrides), json.dumps(settings), error=RuntimeError))
    if return_columns is not None:
        return df[_match_columns(df, return_columns)]
    return df


def _norm(name):
    return " ".join(str(name).replace("_", " ").replace('"', "").split()).lower()


def _match_columns(df, names):
    by_norm = {_norm(c): c for c in df.columns}
    out = []
    for n in [names] if isinstance(names, str) else names:
        c = by_norm.get(_norm(n))
        if c is None:
            raise KeyError(f"No result named {n!r}")
        out.append(c)
    return out


def pysd_model(**read_vensim_kwargs):
    """
    The current model translated with PySD (``pysd.read_vensim``). Returns a fresh ``pysd`` model
    on every call; translations are cached, so calling it again is cheap until the model changes.
    """
    import pysd

    text = mdl()
    digest = hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]
    os.makedirs(_WORK_DIR, exist_ok=True)
    mdl_path = os.path.join(_WORK_DIR, f"model_{digest}.mdl")
    py_path = mdl_path[:-4] + ".py"
    if os.path.exists(py_path) and not read_vensim_kwargs:
        return pysd.load(py_path)
    with open(mdl_path, "w", encoding="utf-8") as f:
        f.write(text)
    try:
        return pysd.read_vensim(mdl_path, **read_vensim_kwargs)
    except Exception as e:
        raise RuntimeError(f"PySD could not translate the model: {e}") from e


def set_constant(name, value=None):
    """
    Changes constants of the shared model (everybody sees the change; undo with Ctrl+Z in the editor).
    ``set_constant("contact rate", 8)`` or ``set_constant({"contact rate": 8, "infectivity": 0.1})``.
    """
    changes = dict(name) if isinstance(name, dict) else {name: value}
    for k, v in changes.items():
        if v is None:
            raise ValueError(f"No value given for {k!r}")
        _call(_bridge.set_constant, str(k), float(v))


def add_run(data, name="Python", *, color=None):
    """
    Shows simulation results in SysDynLab's graphs next to its own runs (e.g. to compare PySD with SysDynLab).
    ``data``: a DataFrame indexed by time (like ``model.run()``) or a dict {variable: values} with a "time" key.
    Columns are matched with the model's variables by name. Returns the matched column names.
    """
    import numpy as np
    import pandas as pd
    from pyodide.ffi import to_js

    df = pd.DataFrame(data) if not isinstance(data, pd.DataFrame) else data
    if "time" in df.columns:
        df = df.set_index("time")
    time = np.asarray(df.index, dtype=np.float64)
    keys, columns = [], []
    for c in df.columns:
        values = pd.to_numeric(df[c], errors="coerce")
        if values.notna().any():
            keys.append(str(c))
            columns.append(np.asarray(values, dtype=np.float64))
    flat = np.concatenate(columns) if columns else np.empty(0)
    matched = _bridge.add_run(str(name), to_js(keys), to_js(time), to_js(flat), color or "")
    matched = list(matched.to_py()) if hasattr(matched, "to_py") else list(matched)
    if not matched:
        raise ValueError("None of the columns matches a variable of the model")
    return matched


# ---------------------------------------------------------------- editing


def _camel(key):
    """non_negative -> nonNegative (keys of the editing operations are camelCase)."""
    head, *rest = str(key).split("_")
    return head + "".join(p[:1].upper() + p[1:] for p in rest)


def _op(op):
    """An operation dict with snake_case names accepted: {"op": "add_variable", "non_negative": True}."""
    if not isinstance(op, dict):
        raise TypeError(f"An operation must be a dict, not {type(op).__name__}")
    out = {}
    for k, v in op.items():
        key = _camel(k)
        out[key] = _camel(v) if key == "op" and isinstance(v, str) else v
    return out


class EditResult(dict):
    """What edit() did: changed, results (one per operation), warnings, diagnosis (problems of the model)."""

    def __repr__(self):
        d = self.get("diagnosis") or {}
        n = len(self.get("results") or [])
        head = ("Checked" if self.get("dryRun") else "Applied") + f" {n} operation{'s' if n != 1 else ''}"
        if not self.get("changed"):
            head += " (nothing changed)"
        lines = [head + " - model " + ("OK" if d.get("ok") and not d.get("errors") else f"has {d.get('errors', 0)} error(s)")]
        for w in self.get("warnings") or []:
            lines.append("  warning: " + w)
        for p in (d.get("problems") or [])[:10]:
            if p.get("severity") == "info":
                continue
            who = (p.get("variable") + ": ") if p.get("variable") else ""
            lines.append(f"  {p.get('severity')}: {who}{p.get('message')}")
        return "\n".join(lines)


def edit(ops, *, dry_run=False, links=None):
    """
    Changes the model with editing operations, the same as SysDynLab's REST API and AI (MCP) tools:
    addVariable, updateVariable, renameVariable, deleteVariable, connectFlow, addLink, deleteLink,
    setSettings, addDimension, setScenario, addComment, addGraph, ...  (snake_case names work too).

    All operations are applied together - in the editor as one step that Ctrl+Z undoes - or, if one is
    invalid, none (ValueError naming it). New variables are placed in the diagram and their arrows drawn.
    dry_run=True only checks. links: "sync" (default), "add" or "none" for the automatic arrows.
    Returns an EditResult (a dict: changed, results, warnings, diagnosis).
    """
    if isinstance(ops, dict):
        ops = [ops]
    options = {"dryRun": bool(dry_run)}
    if links is not None:
        options["links"] = str(links)
    res = json.loads(_call(_bridge.edit, json.dumps([_op(o) for o in ops]), json.dumps(options)))
    return EditResult(res)


def _fields(**kwargs):
    return {_camel(k): v for k, v in kwargs.items() if v is not None}


def _expr(value):
    return value if isinstance(value, str) else repr(float(value)) if isinstance(value, float) else str(value)


def add_stock(name, initial, *, units=None, doc=None, non_negative=None, view=None, x=None, y=None, **fields):
    """Adds a stock (level). ``initial``: its initial value (number or expression). Flows fill in its net rate."""
    return edit([{"op": "addVariable", "name": name, "kind": "stock", "initial": _expr(initial),
                  **_fields(units=units, doc=doc, non_negative=non_negative, view=view, x=x, y=y, **fields)}])


def add_flow(name, equation, *, source=None, to=None, units=None, doc=None, view=None, x=None, y=None, **fields):
    """
    Adds a flow (rate) drawn as a pipe from the stock ``source`` to the stock ``to`` (None: a cloud).
    The flow is added to ``to``'s and subtracted from ``source``'s net rate. (``from`` is a Python keyword.)
    """
    op = {"op": "addVariable", "name": name, "kind": "flow", "equation": _expr(equation),
          **_fields(units=units, doc=doc, view=view, x=x, y=y, **fields)}
    if source is not None:
        op["from"] = source
    if to is not None:
        op["to"] = to
    return edit([op])


def add_aux(name, equation, *, units=None, doc=None, view=None, x=None, y=None, **fields):
    """Adds an auxiliary variable with the given equation (Vensim syntax)."""
    return edit([{"op": "addVariable", "name": name, "kind": "aux", "equation": _expr(equation),
                  **_fields(units=units, doc=doc, view=view, x=x, y=y, **fields)}])


def add_constant(name, value, *, units=None, doc=None, min=None, max=None, step=None, **fields):
    """Adds a constant (an auxiliary with a number); min/max/step set its slider range."""
    rng = _fields(min=min, max=max, step=step)
    return edit([{"op": "addVariable", "name": name, "kind": "aux", "equation": _expr(value),
                  **_fields(units=units, doc=doc, range=rng or None, **fields)}])


def add_lookup(name, points, *, units=None, doc=None, **fields):
    """Adds a lookup (graphical function) from (x, y) pairs; use it in equations as ``name(input)``."""
    pts = [[float(px), float(py)] for px, py in points]
    return edit([{"op": "addVariable", "name": name, "kind": "lookup", "lookup": {"points": pts},
                  **_fields(units=units, doc=doc, **fields)}])


def set_equation(name, equation, *, initial=None):
    """Changes the equation of a variable (and the initial value of a stock)."""
    return edit([{"op": "updateVariable", "name": name, "equation": _expr(equation),
                  **({"initial": _expr(initial)} if initial is not None else {})}])


def update_variable(name, **fields):
    """Changes fields of a variable: equation, initial, units, doc, kind, range, non_negative, ... (None removes a field)."""
    return edit([{"op": "updateVariable", "name": name, **{_camel(k): v for k, v in fields.items()}}])


def rename_variable(name, new_name):
    """Renames a variable and every reference to it."""
    return edit([{"op": "renameVariable", "name": name, "newName": new_name}])


def delete_variable(name):
    """Deletes a variable and its diagram elements."""
    return edit([{"op": "deleteVariable", "name": name}])


def add_link(source, target, polarity=None):
    """Draws a causal arrow from ``source`` to ``target`` (polarity "+" or "-")."""
    return edit([{"op": "addLink", "from": source, "to": target, **({"polarity": polarity} if polarity else {})}])


def delete_link(source, target):
    """Removes the arrows from ``source`` to ``target``."""
    return edit([{"op": "deleteLink", "from": source, "to": target}])


def set_settings(*, initial_time=None, final_time=None, time_step=None, saveper=None, time_units=None, method=None):
    """Changes the simulation settings of the model (for everybody)."""
    s = _fields(initial_time=initial_time, final_time=final_time, time_step=time_step, time_units=time_units, method=method)
    if saveper is not None:
        s["saveStep"] = saveper
    return edit([{"op": "setSettings", **s}])


def check():
    """Problems of the model (errors, warnings) as a DataFrame; empty when the model is fine."""
    import pandas as pd

    d = json.loads(_call(_bridge.check, error=RuntimeError))
    return pd.DataFrame(d["problems"], columns=["severity", "variable", "field", "message", "code"])


def summary():
    """The model without the diagram: settings, variables (flows with their stocks), subscripts, scenarios."""
    return json.loads(_call(_bridge.summary, error=RuntimeError))
