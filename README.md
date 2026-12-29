# dsh-web-fast

Manage the official CLI `dsh web` server from the DSH Desktop sidebar: pick a labelled local IPv4 address (Hyper-V / physical / proxy TUN), start it in a hidden window, copy the `?token=` access URL, inspect and copy logs, and automatically stop the managed WebUI (freeing its port) when the plugin is uninstalled or disabled.

See [README.zh.md](./README.zh.md) for the Chinese guide.

## Install

In DSH Desktop **Plugins → Add Plugin**, enter:

```
https://github.com/summer-sea/dsh-web-fast
```

or `dsh plugin --profile desktop add github:summer-sea/dsh-web-fast`.

Requires Node.js, Git, pnpm, and the globally installed `@deepseek-ai/dsh` CLI.

## Constraints

- No scheduled tasks, no firewall rules, no boot auto-start.
- Panel HTTP routes are loopback-only + same-origin.
- Windows spawns `node.exe …\@deepseek-ai\dsh\lib\bin.js web` directly (never `dsh.cmd`) to avoid `spawn EINVAL`.
- Closing DSH Desktop does not stop the WebUI; uninstalling/disabling this plugin does.

## License

MIT
