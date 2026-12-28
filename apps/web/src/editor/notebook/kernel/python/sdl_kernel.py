"""
IPython shell of the SysDynLab notebook kernel (runs in Pyodide inside a Web Worker).

Outputs are sent to the page as nbformat-like messages through the `emit`
callback given to `init` (kind, JSON payload).
"""

import base64
import json
import os
import re
import shlex
import sys

_emit_js = None
shell = None


def _json_default(o):
    if isinstance(o, (bytes, bytearray, memoryview)):
        return base64.b64encode(bytes(o)).decode("ascii")
    return str(o)


def _emit(kind, payload):
    _emit_js(kind, json.dumps(payload, default=_json_default))


def _flush():
    for s in (sys.stdout, sys.stderr):
        try:
            s.flush()
        except Exception:
            pass


class _Stream:
    """sys.stdout / sys.stderr replacement that forwards text to the page."""

    def __init__(self, name):
        self.name = name
        self._buf = []
        self._size = 0

    def write(self, s):
        if not isinstance(s, str):
            raise TypeError(f"write() argument must be str, not {type(s).__name__}")
        if s:
            self._buf.append(s)
            self._size += len(s)
            if "\n" in s or "\r" in s or self._size > 8192:
                self.flush()
        return len(s)

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    def flush(self):
        if self._buf:
            text = "".join(self._buf)
            self._buf = []
            self._size = 0
            _emit("stream", {"name": self.name, "text": text})

    def isatty(self):
        return False

    def readable(self):
        return False

    def writable(self):
        return True

    def fileno(self):
        raise OSError("not a real file")

    @property
    def encoding(self):
        return "utf-8"

    @property
    def errors(self):
        return "strict"


def _make_shell_class():
    from IPython.core.displayhook import DisplayHook
    from IPython.core.displaypub import DisplayPublisher
    from IPython.core.display_trap import DisplayTrap
    from IPython.core.interactiveshell import InteractiveShell

    class Publisher(DisplayPublisher):
        def publish(self, data, metadata=None, source=None, *, transient=None, update=False, **kwargs):
            _flush()
            _emit(
                "display_data",
                {"data": data, "metadata": metadata or {}, "transient": transient or {}, "update": bool(update)},
            )

        def clear_output(self, wait=False):
            _flush()
            _emit("clear_output", {"wait": bool(wait)})

    class Hook(DisplayHook):
        def start_displayhook(self):
            self._msg = None

        def write_output_prompt(self):
            pass

        def write_format_data(self, format_dict, md_dict=None):
            self._msg = {"data": format_dict, "metadata": md_dict or {}}

        def finish_displayhook(self):
            _flush()
            if self._msg is not None:
                _emit("execute_result", {**self._msg, "execution_count": self.prompt_count})
            self._msg = None

    class Shell(InteractiveShell):
        def init_display_pub(self):
            self.display_pub = Publisher(parent=self, shell=self)
            self.configurables.append(self.display_pub)

        def init_displayhook(self):
            self.displayhook = Hook(parent=self, shell=self, cache_size=self.cache_size)
            self.configurables.append(self.displayhook)
            self.display_trap = DisplayTrap(hook=self.displayhook)

        def _showtraceback(self, etype, evalue, stb):
            _flush()
            _emit(
                "error",
                {"ename": getattr(etype, "__name__", str(etype)), "evalue": str(evalue), "traceback": list(stb)},
            )

        def enable_gui(self, gui=None):
            pass

        def system(self, cmd):
            print("Shell commands (!) are not available in the browser. Use %pip install <package> to install packages.", file=sys.stderr)

        system_raw = system

        def getoutput(self, cmd, split=True, depth=0):
            self.system(cmd)
            return []

    return Shell


_PIP_RE = re.compile(r"^(\s*)[%!]\s*pip3?\s+(.*)$")
_MAGIC_PIP_RE = re.compile(r"^(\s*)%\s*(?:micro)?pip\s+(.*)$")


def _pip_transformer(lines):
    """`%pip install x` / `!pip install x` -> `await __sdl_pip__('install x')` (micropip is asynchronous)."""
    out = []
    for line in lines:
        m = _PIP_RE.match(line) or _MAGIC_PIP_RE.match(line)
        if m:
            nl = "\n" if line.endswith("\n") else ""
            out.append(f"{m.group(1)}await __sdl_pip__({m.group(2).strip()!r}){nl}")
        else:
            out.append(line)
    return out


async def _pip(args):
    import micropip

    parts = shlex.split(args)
    if not parts:
        print("Usage: %pip install <package> ...")
        return
    cmd, rest = parts[0], [p for p in parts[1:] if not p.startswith("-")]
    if cmd == "install":
        if not rest:
            print("Usage: %pip install <package> ...")
            return
        special = [p for p in rest if re.split(r"[<>=!~\[ ]", p, maxsplit=1)[0].lower() == "pysd"]
        others = [p for p in rest if p not in special]
        if special:
            import _sdl_bridge

            await _sdl_bridge.ensure_pysd()
            print("PySD is ready.")
        if others:
            await micropip.install(others, keep_going=True)
            print("Successfully installed", ", ".join(others))
    elif cmd == "uninstall":
        micropip.uninstall(rest)
        print("Uninstalled", ", ".join(rest))
    elif cmd in ("list", "freeze"):
        for name, pkg in sorted(micropip.list().items()):
            print(f"{name}=={pkg.version}" if cmd == "freeze" else f"{name:<32} {pkg.version}")
    else:
        print(f"%pip {cmd} is not supported in the browser (use install, uninstall or list)", file=sys.stderr)


def _install_matplotlib_hook(font_path):
    """Configures matplotlib when it is first imported: inline figures and a Japanese-capable font."""
    import importlib.abc
    import importlib.util

    def configure(mpl):
        if not font_path or not os.path.exists(font_path):
            return
        try:
            from matplotlib import font_manager

            font_manager.fontManager.addfont(font_path)
            name = font_manager.FontProperties(fname=font_path).get_name()
            # matplotlib falls back along font.family (not within font.sans-serif)
            family = mpl.rcParams["font.family"]
            family = [family] if isinstance(family, str) else list(family)
            if name not in family:
                mpl.rcParams["font.family"] = [*family, name]
            mpl.rcParams["axes.unicode_minus"] = False
        except Exception as e:  # never break `import matplotlib`
            print(f"(font setup failed: {e})", file=sys.stderr)

    class Finder(importlib.abc.MetaPathFinder):
        def find_spec(self, name, path, target=None):
            if name != "matplotlib":
                return None
            sys.meta_path.remove(self)
            spec = importlib.util.find_spec(name)
            if spec is None or spec.loader is None:
                return spec
            exec_module = spec.loader.exec_module

            def exec_and_configure(module):
                exec_module(module)
                configure(module)

            spec.loader.exec_module = exec_and_configure
            return spec

    sys.meta_path.insert(0, Finder())


def _pager(data, start=0, screen_lines=0, pager_cmd=None):
    """`obj?` and help pages are shown as text output."""
    if isinstance(data, dict):
        data = data.get("text/plain", "")
    print(data)


def init(emit, font_path=None):
    """Creates the shell. Returns the Python version."""
    global _emit_js, shell
    _emit_js = emit
    os.environ["MPLBACKEND"] = "module://matplotlib_inline.backend_inline"
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    os.makedirs("/home/pyodide", exist_ok=True)
    os.chdir("/home/pyodide")
    sys.stdout = _Stream("stdout")
    sys.stderr = _Stream("stderr")
    _install_matplotlib_hook(font_path)

    Shell = _make_shell_class()
    shell = Shell.instance(colors="Linux", autoawait=True)
    shell.input_transformers_cleanup.insert(0, _pip_transformer)
    shell.user_ns["__sdl_pip__"] = _pip
    try:
        from IPython.core import page

        page.page = _pager
        shell.set_hook("show_in_pager", lambda _self, data, start=0, screen_lines=0, pager_cmd=None: _pager(data))
    except Exception:
        pass
    shell.run_cell("import sysdynlab as sdl", store_history=False, silent=True)
    return sys.version.split()[0]


def prepare(code):
    """
    What a cell needs before it runs: its code with magics expanded (for loadPackagesFromImports),
    Pyodide packages it uses without importing them, and whether it uses PySD.
    """
    try:
        transformed = shell.transform_cell(code)
    except Exception:
        transformed = code
    packages = []
    if re.search(r"\bsdl\.|\bsysdynlab\b", code) and "pandas" not in sys.modules:
        packages += ["numpy", "pandas"]
    # pandas / PySD plotting imports matplotlib by itself
    if re.search(r"\.plot\b|\.hist\(|\.boxplot\(", code) and "matplotlib" not in sys.modules:
        packages.append("matplotlib")
    return json.dumps(
        {
            "transformed": transformed,
            "packages": packages,
            "pysd": bool(re.search(r"\bpysd\b|\bpysd_model\b", code)) and "pysd" not in sys.modules,
        }
    )


async def execute(code):
    try:
        transformed = shell.transform_cell(code)
        exc = None
    except Exception:
        transformed = code
        exc = sys.exc_info()
    result = None
    try:
        result = await shell.run_cell_async(
            code, store_history=True, transformed_cell=transformed, preprocessing_exc_tuple=exc
        )
    finally:
        # run_cell() normally triggers these (matplotlib's inline figures are flushed on post_execute)
        try:
            shell.events.trigger("post_execute")
            shell.events.trigger("post_run_cell", result)
        finally:
            _flush()
    ok = result is not None and result.success
    return json.dumps({"ok": ok, "count": shell.execution_count - 1})


def complete(code, pos):
    """Completions at character offset `pos` of the cell: replacements for code[start:end]."""
    from IPython.core.completer import provisionalcompleter

    try:
        with provisionalcompleter():
            completions = list(shell.Completer.completions(code, pos))
    except Exception:
        completions = []
    if not completions:
        return json.dumps({"matches": [], "start": pos, "end": pos})
    start = min(c.start for c in completions)
    end = max(c.end for c in completions)
    matches = []
    for c in completions[:200]:
        # widen every completion to the common range
        text = code[start : c.start] + c.text + code[c.end : end]
        if text not in matches:
            matches.append(text)
    return json.dumps({"matches": matches, "start": start, "end": end})
