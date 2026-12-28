/**
 * `sysdynlab.py`: a dependency-free Python client of the REST API, usable as a
 * library (`from sysdynlab import Client`) and as a command line tool. It is
 * part of the Agent Skill (./skill.ts) and can be downloaded on its own.
 * `__SYSDYNLAB_URL__` is replaced with the server's public URL and
 * `__SYSDYNLAB_TOKEN__` with the user's API token (or nothing).
 */
export const PYTHON_CLIENT = String.raw`#!/usr/bin/env python3
"""
SysDynLab API client - Python 3.8+, standard library only.

Library:
    from sysdynlab import Client
    sdl = Client()                                   # SYSDYNLAB_URL / SYSDYNLAB_TOKEN
    pid = sdl.create_project("Bathtub")["id"]
    sdl.edit(pid, [
        {"op": "addVariable", "name": "Water", "kind": "stock", "initial": "50"},
        {"op": "addVariable", "name": "outflow", "from": "Water", "equation": "Water / 4"},
    ])
    run = sdl.simulate(pid)                          # {"time": [...], "series": {...}}

Command line (python3 sysdynlab.py --help):
    context | projects | create | summary | model | edit | simulate | export | import | snapshots | snapshot | restore
    notebooks | notebook | add-cell | set-cell | run

A project given as "." is the one the user has open in SysDynLab (see context), a
notebook given as "." the notebook they have open there.

Notebook cells run in the browser of the user (where SysDynLab runs Python), so for
add-cell --run / run the project must be open there with the same account.

The API token comes from --token, the SYSDYNLAB_TOKEN environment variable, the
token this file was downloaded with (DEFAULT_TOKEN; keep the file private then),
or the file ~/.config/sysdynlab/token. Create tokens in SysDynLab under
Account settings > AI assistants & scripts.
"""

import argparse
import base64
import csv
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_URL = "__SYSDYNLAB_URL__"
DEFAULT_TOKEN = "__SYSDYNLAB_TOKEN__"
TOKEN_FILE = os.path.join(os.path.expanduser("~"), ".config", "sysdynlab", "token")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)

__all__ = ["Client", "SysDynLabError"]


class SysDynLabError(Exception):
    """An API request failed: status is the HTTP status, code SysDynLab's error code."""

    def __init__(self, message, status=None, code=None, body=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.body = body


def _read_token_file():
    try:
        with open(TOKEN_FILE, encoding="utf-8") as f:
            return f.read().strip() or None
    except OSError:
        return None


class Client:
    def __init__(self, url=None, token=None, timeout=120):
        self.url = (url or os.environ.get("SYSDYNLAB_URL") or DEFAULT_URL).rstrip("/")
        self.token = token or os.environ.get("SYSDYNLAB_TOKEN") or DEFAULT_TOKEN or _read_token_file()
        self.timeout = timeout
        if not self.token:
            raise SysDynLabError(
                "No API token. Create one in SysDynLab (Account settings > AI assistants & scripts) and set SYSDYNLAB_TOKEN "
                "or write it to " + TOKEN_FILE
            )

    # ------------------------------------------------------------------ HTTP

    def request(self, method, path, body=None, *, text=None, raw=False, timeout=None):
        """Calls the REST API: body is sent as JSON, text as text/plain."""
        headers = {"Authorization": "Bearer " + self.token, "Accept": "application/json"}
        data = None
        if text is not None:
            data = text.encode("utf-8")
            headers["Content-Type"] = "text/plain; charset=utf-8"
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as res:
                payload = res.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            text_body = e.read().decode("utf-8", "replace")
            try:
                err = json.loads(text_body)
            except ValueError:
                err = {}
            info = err.get("error") or {}
            message = info.get("message") or text_body or str(e)
            if err.get("diagnostics"):
                message += "\n" + "\n".join(
                    "  - " + ((d.get("varName") + ": ") if d.get("varName") else "") + d.get("message", "")
                    for d in err["diagnostics"]
                    if d.get("severity") == "error"
                )
            raise SysDynLabError(message, e.code, info.get("code"), err) from None
        except urllib.error.URLError as e:
            raise SysDynLabError("Cannot reach " + self.url + ": " + str(e.reason)) from None
        if raw:
            return payload
        return json.loads(payload) if payload else None

    # -------------------------------------------------------------- projects

    def projects(self):
        """The projects you can open (most recently changed first)."""
        return self.request("GET", "/api/projects")["projects"]

    def editors(self):
        """
        What the user has open in SysDynLab, most recently used window first: [{"project", "shows",
        "view", "notebook", "selected", "editing", "lastActive"}] (empty when nothing is open).
        """
        return self.request("GET", "/api/users/me/editors")["editors"]

    def current(self):
        """The editor window the user used last (see editors), or None."""
        editors = self.editors()
        return editors[0] if editors else None

    def project_id(self, project):
        """Id of a project given by id, editor URL, exact name, or "." (the project open in SysDynLab)."""
        if isinstance(project, dict):
            return project["id"]
        if str(project).strip() == ".":
            cur = self.current()
            if not cur:
                raise SysDynLabError("The user has no project open in SysDynLab; give the project (id, URL or name)")
            return cur["project"]["id"]
        m = _UUID.search(str(project))
        if m:
            return m.group(0).lower()
        matches = [p for p in self.projects() if p["name"].strip().lower() == str(project).strip().lower()]
        if not matches:
            raise SysDynLabError("No project named %r" % project)
        if len(matches) > 1:
            raise SysDynLabError("Several projects are named %r: %s" % (project, ", ".join(p["id"] for p in matches)))
        return matches[0]["id"]

    def url_of(self, project):
        return self.url + "/p/" + self.project_id(project)

    def create_project(self, name, description="", mdl=None, model=None):
        """Creates a project (empty, from Vensim .mdl text, or from a model dict). Returns its summary."""
        body = {"name": name, "description": description}
        if mdl is not None:
            body["mdl"] = mdl
        if model is not None:
            body["model"] = model
        return self.request("POST", "/api/projects", body)["project"]

    # ----------------------------------------------------------------- model

    def summary(self, project):
        """Variables (name, kind, equation, units, ...), settings and the diagnosis, without diagram geometry."""
        return self.request("GET", "/api/projects/%s/summary" % self.project_id(project))

    def model(self, project):
        """The complete model JSON (including the diagram)."""
        return self.request("GET", "/api/projects/%s/model" % self.project_id(project))

    def edit(self, project, ops, dry_run=False, links=None):
        """
        Applies editing operations (all or none). Returns {changed, results, warnings, diagnosis}.
        Raises SysDynLabError naming the operation when one is invalid.
        """
        body = {"ops": list(ops), "dryRun": bool(dry_run)}
        if links:
            body["links"] = links
        return self.request("POST", "/api/projects/%s/edit" % self.project_id(project), body)

    def replace_model(self, project, model=None, mdl=None):
        """Replaces the whole model with a model dict or Vensim .mdl text (a snapshot is saved first)."""
        pid = self.project_id(project)
        if mdl is not None:
            return self.request("PUT", "/api/projects/%s/model" % pid, text=mdl)
        return self.request("PUT", "/api/projects/%s/model" % pid, model)

    def export_mdl(self, project):
        """The model as Vensim .mdl text."""
        return self.request("GET", "/api/projects/%s/export?format=mdl" % self.project_id(project), raw=True)

    def simulate(self, project, overrides=None, settings=None, variables=None):
        """Runs a simulation. Returns {"time": [...], "series": {name: [...]}, ...}."""
        body = {}
        if overrides:
            body["overrides"] = {str(k): float(v) for k, v in overrides.items()}
        if settings:
            body["settings"] = settings
        if variables:
            body["variables"] = list(variables)
        return self.request("POST", "/api/projects/%s/simulate" % self.project_id(project), body)

    def simulate_frame(self, project, **kwargs):
        """Like simulate(), as a pandas DataFrame indexed by time (needs pandas)."""
        import pandas as pd

        res = self.simulate(project, **kwargs)
        return pd.DataFrame(res["series"], index=pd.Index(res["time"], name="time"))

    # ------------------------------------------------------------- snapshots

    def snapshots(self, project):
        return self.request("GET", "/api/projects/%s/snapshots" % self.project_id(project))["snapshots"]

    def create_snapshot(self, project, label):
        return self.request("POST", "/api/projects/%s/snapshots" % self.project_id(project), {"label": label})["snapshot"]

    def restore_snapshot(self, project, snapshot_id):
        return self.request("POST", "/api/projects/%s/snapshots/%s/restore" % (self.project_id(project), snapshot_id), {})

    # ------------------------------------------------------------- notebooks

    def _nb(self, project, notebook):
        pid = self.project_id(project)
        if str(notebook).strip() == ".":
            open_nb = [e["notebook"] for e in self.editors() if e["project"]["id"] == pid and e.get("notebook")]
            if not open_nb:
                raise SysDynLabError("The user has no notebook of this project open; give the notebook (id or name)")
            notebook = open_nb[0]["id"]
        return "/api/projects/%s/notebooks/%s" % (pid, urllib.parse.quote(str(notebook), safe=""))

    def notebooks(self, project):
        """The Python notebooks of a project: [{"id", "name", "cells"}]."""
        return self.request("GET", "/api/projects/%s/notebooks" % self.project_id(project))["notebooks"]

    def notebook(self, project, notebook):
        """A notebook (id or name) with its cells: id, type, source and the text of the last output."""
        return self.request("GET", self._nb(project, notebook))

    def add_cells(self, project, notebook, cells, after=None, run=False, timeout=None, create=True):
        """
        Adds cells to a notebook (with create=True it is created when there is none with that name).
        cells: code strings or {"type": "code" | "markdown", "source": ...}. run=True also runs the new
        code cells in the user's browser and returns their outputs under "run" (see run_cells).
        """
        body = {"cells": [c if isinstance(c, dict) else {"source": str(c)} for c in cells], "run": bool(run), "create": bool(create)}
        if after:
            body["after"] = after
        if timeout:
            body["timeoutSeconds"] = int(timeout)
        return self.request("POST", self._nb(project, notebook) + "/cells", body, timeout=self._run_timeout(timeout) if run else None)

    def update_cell(self, project, notebook, cell_id, source):
        return self.request("PATCH", self._nb(project, notebook) + "/cells/" + urllib.parse.quote(cell_id, safe=""), {"source": source})

    def delete_cell(self, project, notebook, cell_id):
        return self.request("DELETE", self._nb(project, notebook) + "/cells/" + urllib.parse.quote(cell_id, safe=""))

    def run_cells(self, project, notebook, cell_ids=None, timeout=None):
        """
        Runs cells (default: all code cells) in the browser of the user, where the project must be open.
        Returns {"status": "done" | "timeout", "cells": [{"id", "ran", "ok", "output", "images": [{"mimeType", "data"}]}]}.
        """
        body = {}
        if cell_ids:
            body["cellIds"] = list(cell_ids)
        if timeout:
            body["timeoutSeconds"] = int(timeout)
        return self.request("POST", self._nb(project, notebook) + "/run", body, timeout=self._run_timeout(timeout))

    def _run_timeout(self, timeout):
        return max(self.timeout, int(timeout or 60) + 30)


# ------------------------------------------------------------------ command line


def _print_json(value):
    json.dump(value, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


def _read_ops(arg):
    text = sys.stdin.read() if arg == "-" else (open(arg, encoding="utf-8").read() if os.path.exists(arg) else arg)
    data = json.loads(text)
    return data["ops"] if isinstance(data, dict) and "ops" in data else data


def _parse_value(text):
    try:
        return float(text)
    except ValueError:
        raise argparse.ArgumentTypeError("not a number: " + text)


def _read_code(arg, path):
    if path:
        return open(path, encoding="utf-8").read()
    if arg is None or arg == "-":
        return sys.stdin.read()
    return arg


def _print_run(res, images_dir):
    if res.get("status") == "timeout":
        print(res.get("message") or "still running")
        return
    for cell in res.get("cells", []):
        state = "ok" if cell.get("ok") else ("error" if cell.get("ran") else "not run")
        count = cell.get("executionCount")
        print("--- cell %s [%s]%s" % (cell["id"], state, (" In [%s]" % count) if count is not None else ""))
        if cell.get("output"):
            print(cell["output"].rstrip("\n"))
        for n, img in enumerate(cell.get("images") or []):
            os.makedirs(images_dir, exist_ok=True)
            ext = "jpg" if img.get("mimeType") == "image/jpeg" else "png"
            path = os.path.join(images_dir, "%s-%d.%s" % (cell["id"], n + 1, ext))
            with open(path, "wb") as f:
                f.write(base64.b64decode(img["data"]))
            print("image: " + os.path.abspath(path))


def main(argv=None):
    p = argparse.ArgumentParser(prog="sysdynlab.py", description="SysDynLab command line client")
    p.add_argument("--url", help="SysDynLab URL (default: $SYSDYNLAB_URL or " + DEFAULT_URL + ")")
    p.add_argument("--token", help="API token (default: $SYSDYNLAB_TOKEN, the token in this file, or " + TOKEN_FILE + ")")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("context", help="what the user has open in SysDynLab (project, view or notebook, selection)")
    sub.add_parser("projects", help="list projects")
    c = sub.add_parser("create", help="create a project")
    c.add_argument("name")
    c.add_argument("--description", default="")
    c.add_argument("--mdl", help="import this Vensim .mdl file")
    for name, helptext in (("summary", "variables, settings and problems"), ("model", "complete model JSON")):
        s = sub.add_parser(name, help=helptext)
        s.add_argument("project", help="id, URL, exact name, or . for the project open in SysDynLab")
    e = sub.add_parser("edit", help="apply editing operations (JSON list, file, or - for stdin)")
    e.add_argument("project")
    e.add_argument("ops")
    e.add_argument("--dry-run", action="store_true", help="only check, change nothing")
    e.add_argument("--links", choices=["sync", "add", "none"])
    s = sub.add_parser("simulate", help="run a simulation")
    s.add_argument("project")
    s.add_argument("--set", action="append", default=[], metavar="NAME=VALUE", help="override a constant for this run")
    s.add_argument("--vars", help="comma separated variables to output")
    s.add_argument("--final-time", type=float)
    s.add_argument("--csv", action="store_true", help="print CSV instead of JSON")
    x = sub.add_parser("export", help="export as Vensim .mdl")
    x.add_argument("project")
    x.add_argument("-o", "--output")
    i = sub.add_parser("import", help="replace the model with a Vensim .mdl file")
    i.add_argument("project")
    i.add_argument("mdl_file")
    s = sub.add_parser("snapshots", help="list saved versions")
    s.add_argument("project")
    s = sub.add_parser("snapshot", help="save the current version")
    s.add_argument("project")
    s.add_argument("label")
    s = sub.add_parser("restore", help="restore a saved version")
    s.add_argument("project")
    s.add_argument("snapshot_id")
    s = sub.add_parser("notebooks", help="list the Python notebooks of a project")
    s.add_argument("project")
    s = sub.add_parser("notebook", help="show the cells of a notebook (source and last outputs)")
    s.add_argument("project")
    s.add_argument("notebook", help="notebook id or name")
    s.add_argument("--json", action="store_true")
    images_help = "where plots are saved (default: ./sysdynlab-images)"
    s = sub.add_parser("add-cell", help="add a cell (to a new notebook only with --new); --run runs it in the user's browser")
    s.add_argument("project")
    s.add_argument("notebook")
    s.add_argument("code", nargs="?", help="the code (or - for stdin)")
    s.add_argument("--file", help="read the code from this file")
    s.add_argument("--markdown", action="store_true", help="a Markdown cell")
    s.add_argument("--after", help="insert after this cell id")
    s.add_argument("--new", action="store_true", help="create the notebook if there is none of that name")
    s.add_argument("--run", action="store_true")
    s.add_argument("--timeout", type=int, help="seconds to wait for the outputs (default 60)")
    s.add_argument("--images", default="sysdynlab-images", help=images_help)
    s = sub.add_parser("set-cell", help="replace the source of a cell")
    s.add_argument("project")
    s.add_argument("notebook")
    s.add_argument("cell_id")
    s.add_argument("code", nargs="?", help="the code (or - for stdin)")
    s.add_argument("--file")
    s = sub.add_parser("run", help="run cells in the user's browser and print their outputs")
    s.add_argument("project")
    s.add_argument("notebook")
    s.add_argument("--cells", help="comma separated cell ids (default: all code cells)")
    s.add_argument("--timeout", type=int, help="seconds to wait for the outputs (default 60)")
    s.add_argument("--images", default="sysdynlab-images", help=images_help)
    args = p.parse_args(argv)

    try:
        sdl = Client(args.url, args.token)
        if args.cmd == "context":
            editors = sdl.editors()
            if editors:
                _print_json({"current": editors[0], "others": editors[1:]})
            else:
                _print_json({"current": None, "message": "The user has no project open in SysDynLab."})
        elif args.cmd == "projects":
            for pr in sdl.projects():
                print("%s  %-8s %s" % (pr["id"], pr["role"], pr["name"]))
        elif args.cmd == "create":
            mdl = open(args.mdl, encoding="utf-8", errors="replace").read() if args.mdl else None
            pr = sdl.create_project(args.name, args.description, mdl=mdl)
            print(pr["id"])
            print(sdl.url + "/p/" + pr["id"])
        elif args.cmd == "summary":
            _print_json(sdl.summary(args.project))
        elif args.cmd == "model":
            _print_json(sdl.model(args.project))
        elif args.cmd == "edit":
            _print_json(sdl.edit(args.project, _read_ops(args.ops), dry_run=args.dry_run, links=args.links))
        elif args.cmd == "simulate":
            overrides = {}
            for item in args.set:
                if "=" not in item:
                    raise SysDynLabError("--set expects NAME=VALUE, got " + item)
                k, v = item.split("=", 1)
                overrides[k.strip()] = _parse_value(v)
            variables = [v.strip() for v in args.vars.split(",")] if args.vars else None
            settings = {"finalTime": args.final_time} if args.final_time is not None else None
            res = sdl.simulate(args.project, overrides=overrides, settings=settings, variables=variables)
            if args.csv:
                w = csv.writer(sys.stdout, lineterminator="\n")
                keys = list(res["series"])
                w.writerow(["time"] + keys)
                for n, t in enumerate(res["time"]):
                    w.writerow([t] + [res["series"][k][n] for k in keys])
            else:
                _print_json(res)
        elif args.cmd == "export":
            text = sdl.export_mdl(args.project)
            if args.output:
                with open(args.output, "w", encoding="utf-8") as f:
                    f.write(text)
            else:
                sys.stdout.write(text)
        elif args.cmd == "import":
            _print_json(sdl.replace_model(args.project, mdl=open(args.mdl_file, encoding="utf-8", errors="replace").read()))
        elif args.cmd == "snapshots":
            for s in sdl.snapshots(args.project):
                print("%s  %s  %s" % (s["id"], s["createdAt"], s["label"]))
        elif args.cmd == "snapshot":
            print(sdl.create_snapshot(args.project, args.label)["id"])
        elif args.cmd == "restore":
            sdl.restore_snapshot(args.project, args.snapshot_id)
            print("restored")
        elif args.cmd == "notebooks":
            for nb in sdl.notebooks(args.project):
                print("%s  %3d cells  %s" % (nb["id"], nb["cells"], nb["name"]))
        elif args.cmd == "notebook":
            nb = sdl.notebook(args.project, args.notebook)
            if args.json:
                _print_json(nb)
            else:
                print("# %s (%s)" % (nb["name"], nb["id"]))
                for cell in nb["cells"]:
                    count = cell.get("executionCount")
                    print("\n--- %s cell %s%s" % (cell["type"], cell["id"], (" In [%s]" % count) if count is not None else ""))
                    print(cell["source"])
                    if cell.get("output"):
                        print(">>> output:\n" + cell["output"].rstrip("\n"))
        elif args.cmd == "add-cell":
            cell = {"type": "markdown" if args.markdown else "code", "source": _read_code(args.code, args.file)}
            res = sdl.add_cells(args.project, args.notebook, [cell], after=args.after, run=args.run, timeout=args.timeout, create=args.new)
            print("cell %s added to notebook %s%s" % (res["cellIds"][0], res["notebook"], " (new notebook)" if res.get("created") else ""))
            if res.get("run"):
                _print_run(res["run"], args.images)
        elif args.cmd == "set-cell":
            sdl.update_cell(args.project, args.notebook, args.cell_id, _read_code(args.code, args.file))
            print("updated")
        elif args.cmd == "run":
            cells = [c.strip() for c in args.cells.split(",")] if args.cells else None
            res = sdl.run_cells(args.project, args.notebook, cells, timeout=args.timeout)
            _print_run(res, args.images)
            if res.get("status") == "done" and not all(c.get("ok") for c in res.get("cells", []) if c.get("ran")):
                return 2
    except SysDynLabError as e:
        print("error: " + str(e), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;

/** The client for this server; with `token`, that API token is written into it (DEFAULT_TOKEN). */
export function pythonClient(publicUrl: string, token = ''): string {
  return PYTHON_CLIENT.replace('__SYSDYNLAB_URL__', publicUrl).replace('__SYSDYNLAB_TOKEN__', token);
}
