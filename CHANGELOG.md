# Changelog

## v0.4.0

The first public release. The project was called WebVensim before; the old name was close to a trademark of
another company.

- Renamed to **SysDynLab**: packages `@sysdynlab/*`, environment variables `SYSDYNLAB_*`, the Python module
  `sysdynlab` (`sdl` in notebooks), API tokens `sdlt_…`, the Agent Skill and the MCP server name.
- The slider feature is now called **Live Tuning** (ライブ調整).
- Embedding: the archive is `sysdynlab-embed.tar.gz` and the protocol `sdl-embed/1`; its messages are `sdl:*`
  (`wv-embed/1` and `wv:*` before) and otherwise unchanged. The archive now has `LICENSES.txt`.
- The server refuses to start in production with the example `SESSION_SECRET`.
- Notebooks: a cell that prints very much no longer freezes the page.
- The server stops within seconds although a browser keeps an unused connection open.
- MIT license.

There is no migration from WebVensim: names of databases, cookies and tokens changed with the project's.
