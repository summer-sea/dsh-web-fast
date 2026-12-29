# dsh-web-fast

Manage the official CLI `dsh web` server from the DSH Desktop sidebar: pick a labelled local IPv4 address (Hyper-V / physical / proxy TUN), start it in a hidden window, copy the `?token=` access URL, inspect and copy logs, and automatically stop the managed WebUI (freeing its port) when the plugin is uninstalled or disabled.

See [README.zh.md](./README.zh.md) for the Chinese guide.

## Install

In DSH Desktop **Plugins → Add Plugin**, enter:

```
https://github.com/summer-sea/dsh-web-fast
```

or `dsh plugin --profile desktop add github:summer-sea/dsh-web-fast`.

Requires Node.js, Git and pnpm for plugin installation. At runtime it auto-discovers either a global `@deepseek-ai/dsh` CLI or the official DSH Desktop bundle (`DeepSeek Harness.exe` + its `app.asar` embedded CLI), so no extra global CLI install is needed.

## Constraints

- No scheduled tasks, no firewall rules, no boot auto-start.
- Panel HTTP routes are loopback-only + same-origin.
- Windows spawns the official CLI directly (never `dsh.cmd`) to avoid `spawn EINVAL`: global `node.exe …\@deepseek-ai\dsh\lib\bin.js web`, or Desktop-bundled `DeepSeek Harness.exe --expose-internals …\dsh-desktop-host\lib\cli.js web` with `ELECTRON_RUN_AS_NODE=1`.
- Closing DSH Desktop does not stop the WebUI; uninstalling/disabling this plugin does.

## License

MIT
