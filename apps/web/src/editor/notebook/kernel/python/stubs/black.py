"""Stand-in for the `black` formatter, which PySD only uses to pretty-print the Python code it generates."""


class FileMode:
    def __init__(self, *args, **kwargs):
        pass


Mode = FileMode


class NothingChanged(Exception):
    pass


def format_file_contents(src, *, fast=True, mode=None, **kwargs):
    return src


def format_str(src, *, mode=None, **kwargs):
    return src
