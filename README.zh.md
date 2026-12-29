# dsh-web-fast

在 DSH Desktop 侧边栏里管理官方 CLI `dsh web` 服务：列出本机可用 IPv4（标注网卡名，方便避开 Clash/Mihomo 等代理虚拟网卡）、手动选择绑定地址、隐藏窗口启动、一键复制带 token 的访问地址、查看/复制日志、停止与重启；**卸载或禁用插件时自动停止它启动的 WebUI 并释放端口**。

## 安装

在 DSH Desktop 的「插件 → 添加插件」中填 GitHub 仓库地址（安装到 `desktop` profile）：

```
https://github.com/summer-sea/dsh-web-fast
```

或通过命令行：

```cmd
dsh plugin --profile desktop add github:summer-sea/dsh-web-fast
```

前置条件：Node.js（含 npm）、Git、pnpm 在 PATH 中生效；虚机直连 GitHub 若超时，请先配置网络代理。启动 WebUI 时会自动探测以下任一官方 CLI，**无需额外全局安装**：

1. 全局 npm 安装的 `@deepseek-ai/dsh`（`node.exe ...\@deepseek-ai\dsh\lib\bin.js`）；
2. 官方 DSH 桌面端自带的 CLI（`%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe` + `app.asar` 内的 `dsh-desktop-host\lib\cli.js`，以 `ELECTRON_RUN_AS_NODE=1` 调用）。

两者都没有时，插件会在启动失败原因里列出已探测的全部路径。

## 使用

1. 打开侧边栏的「Web 快速启动」面板。
2. 在「连接设置」下拉里手动选择绑定 IP，格式为 `IP ｜ 网卡名 ｜ 类型标签`，例如：
   - `192.168.100.20 ｜ vEthernet (VM-LAN) ｜ Hyper-V · VM-LAN（宿主机内网）`
   - `172.20.221.28 ｜ vEthernet (Default Switch) ｜ Hyper-V · Default Switch（动态外网）`
   - `198.18.0.1 ｜ Mihomo ｜ ⚠ 代理 / TUN 虚拟网卡（通常不选）`
   - 开启 Clash 全局代理新增网卡后，点「刷新网卡」即可重新枚举。
3. 默认端口 `3080`，可修改，点「保存设置」。
4. 点「启动」。插件以隐藏窗口方式直接调用官方 CLI 的 `web --no-open --host <IP> --port <PORT>`，不经过 `dsh.cmd`，规避 Windows 上 Node 的 `spawn EINVAL`。
5. 在「访问地址」卡片点「复制地址」或「打开 WebUI」。每次启动 token 都会更新；同一 IP + 端口下已登录的浏览器通常无需重新输入 token，换 IP 或端口需用当前 token 地址登录一次。
6. 点「停止」结束 WebUI 进程并释放端口；服务运行中改选 IP 后点「重启到新地址」。

## 存储与日志

状态目录：`~/.dsh-web-fast/`

| 文件 | 说明 |
|---|---|
| `config.json` | 连接设置（绑定 IP、端口、外部进程接管开关），卸载后保留 |
| `instance.json` | 当前实例 PID、绑定地址、token URL |
| `dshweb.log` | 官方 `dsh web` 进程的 stdout + stderr，用于提取 token 地址 |
| `plugin.log` | 插件自身的错误与操作日志（环形，最多 500 行） |

面板底部两个日志标签均提供「复制全部」和「清空」；启动失败原因会直接显示在红色状态卡片里，也可一键复制。

## 行为边界

- **不建计划任务、不改防火墙、不开机自启**；面板 API 仅接受回环连接 + 同源请求，宿主机浏览器只能打开 WebUI 页面本身，不能通过宿主机点启停。
- **关闭 DSH Desktop 客户端不会停止 WebUI**：服务以独立会话运行，宿主机仍可访问；要停止请在面板点「停止」，或卸载/禁用插件。
- **卸载 / 禁用插件会停止本插件启动的 WebUI** 并释放端口；更新插件时旧版被卸载，因此 WebUI 会停一次，更新后重新点「启动」即可。
- 停止只针对本插件记录并可识别为 `dsh web` 的进程，不会误杀手工 CMD 窗口起的无关进程（如需接管外部可识别的 `dsh web`，配置中 `allowForeignTakeover` 默认为 true）。
- 官方 `--host` 只接受本机具体 IPv4 字面量，拒绝 `0.0.0.0`；非回环明文 HTTP 会打印 `over plain HTTP` 警告，属正常提示。

## 离线自检

```sh
node scripts/verify.mjs
```

## 许可

MIT
