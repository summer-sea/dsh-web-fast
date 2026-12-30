/**
 * dsh-web-fast — DSH Desktop sidebar panel for the official CLI `dsh web` server.
 *
 * Design constraints (do not relax):
 *   - No scheduled tasks, no firewall rules, no auto-start on boot.
 *   - Loopback + same-origin fence on all panel routes.
 *   - Windows: spawn the official CLI without going through dsh.cmd, to avoid
 *     Node's CVE-2024-27980 spawn EINVAL. Prefers a global npm install
 *     (node.exe + @deepseek-ai/dsh/lib/bin.js); falls back to the official
 *     Desktop bundle (DeepSeek Harness.exe with ELECTRON_RUN_AS_NODE=1 and
 *     app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js).
 *   - Uninstalling / disabling this plugin stops the WebUI it launched and
 *     releases the port (synchronous best-effort kill in dispose).
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, spawnSync, execFile } from 'node:child_process';

const PLUGIN_ID = 'dsh-web-fast';
const ROUTE_ROOT = '/dsh-web-fast';
const STATE_DIR = path.join(os.homedir(), '.dsh-web-fast');
const CONFIG_FILE = path.join(STATE_DIR, 'config.json');
const INSTANCE_FILE = path.join(STATE_DIR, 'instance.json');
const WEB_LOG = path.join(STATE_DIR, 'dshweb.log');
const PLUGIN_LOG = path.join(STATE_DIR, 'plugin.log');

const MAX_PLUGIN_LOG_LINES = 500;
const MAX_LOG_BYTES = 1_000_000;
const READY_URL_RE = /^dsh web:\s+(https?:\/\/\S+?\/\?token=\S+)/gm;
const START_SEPARATOR_RE = /^===== \[[^\]]+\] start \S+ =====$/m;

function urlMatchesHost(url, host) {
  if (!url || !host) return false;
  try { return new URL(url).hostname.toLowerCase() === String(host).toLowerCase(); }
  catch { return false; }
}
const ERROR_PREFIX = '[ERROR] ';
const START_OK_MARK = '启动成功';

// ---------------------------------------------------------------------------
// small utilities
// ---------------------------------------------------------------------------

function nowIso() {
  return new Date().toISOString();
}

/** level: 'info' (normal operations) or 'error' (genuine failures / refusals). */
function logPlugin(message, level = 'info') {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const file = path.join(STATE_DIR, 'plugin.log');
    let lines = [];
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch { /* first line */ }
    const tag = level === 'error' ? ERROR_PREFIX : '';
    lines.push(`[${nowIso()}] ${tag}${message}`);
    if (lines.length > MAX_PLUGIN_LOG_LINES) lines = lines.slice(-MAX_PLUGIN_LOG_LINES);
    fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
  } catch { /* never break the plugin because of logging */ }
}

/** Last genuine error since the last successful start; normal stop logs never qualify. */
export function extractFailure(logText) {
  const lines = String(logText ?? '').split(/\r?\n/);
  let lastSuccess = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(START_OK_MARK)) lastSuccess = i;
  }
  for (let i = lines.length - 1; i > lastSuccess; i--) {
    if (lines[i].includes(ERROR_PREFIX)) return lines[i];
  }
  return null;
}

function readJson(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return { ...fallback };
  }
}

function writeJson(file, data) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function tailText(file, maxBytes = MAX_LOG_BYTES) {
  try {
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function sh(cmd, args, timeout = 10_000) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4_000_000 }, (err, stdout, stderr) => {
        resolve({ out: String(stdout ?? ''), err: err ? String(err.message ?? err) : null, stderr: String(stderr ?? '') });
      });
    } catch (e) {
      resolve({ out: '', err: String(e?.message ?? e), stderr: '' });
    }
  });
}

function systemRoot(env = process.env) {
  return env.SystemRoot || env.WINDIR || 'C:\\Windows';
}

function systemBinary(name, extra = []) {
  if (process.platform !== 'win32') return name;
  const candidates = [path.join(systemRoot(), 'System32', name), ...extra];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return name;
}

function isWildcardHost(host) {
  const h = String(host ?? '').trim().toLowerCase();
  return h === '0.0.0.0' || h === '::' || h === '[::]' || h === '';
}

function isIPv4Literal(host) {
  const parts = String(host ?? '').split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

// ---------------------------------------------------------------------------
// interface discovery & labeling (Windows friendly names come from Node itself)
// ---------------------------------------------------------------------------

const TUN_NAMES = /clash|mihomo|tun|wintun|tap|sing-box|singbox|proxy|代理/i;

export function classifyInterface(name, ip) {
  const n = String(name ?? '');
  if (ip === '127.0.0.1' || /loopback/i.test(n)) {
    return { kind: 'loopback', tag: '仅本机', priority: 90 };
  }
  if (/vEthernet\s*\(Default Switch\)/i.test(n)) {
    return { kind: 'hv-default', tag: 'Hyper-V · Default Switch（动态外网）', priority: 10 };
  }
  if (/vEthernet\s*\(VM-LAN\)/i.test(n)) {
    return { kind: 'hv-lan', tag: 'Hyper-V · VM-LAN（宿主机内网）', priority: 5 };
  }
  if (/^100\.64\./.test(ip) || /tailscale/i.test(n)) {
    return { kind: 'vpn', tag: 'Tailscale / CGNAT 虚拟网卡', priority: 70 };
  }
  if (TUN_NAMES.test(n) || /^198\.18\./.test(ip) || /^169\.254\./.test(ip)) {
    return { kind: 'tun', tag: '⚠ 代理 / TUN 虚拟网卡（通常不选）', priority: 80 };
  }
  if (/^vEthernet/i.test(n)) {
    return { kind: 'hv-other', tag: 'Hyper-V 虚拟交换机', priority: 20 };
  }
  return { kind: 'physical', tag: '物理网卡', priority: 40 };
}

export function listCandidates() {
  const out = [];
  const seen = new Set();
  const nets = os.networkInterfaces();
  for (const [name, list] of Object.entries(nets)) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' && item.family !== 4) continue;
      const ip = item.address;
      if (!isIPv4Literal(ip) || seen.has(ip)) continue;
      seen.add(ip);
      const meta = classifyInterface(name, ip);
      out.push({
        ip,
        netmask: item.netmask ?? '',
        name,
        kind: meta.kind,
        tag: meta.tag,
        priority: meta.priority,
        label: `${ip} ｜ ${name} ｜ ${meta.tag}`,
      });
    }
  }
  out.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name) || a.ip.localeCompare(b.ip));
  return out;
}

// ---------------------------------------------------------------------------
// official CLI command construction (bypass dsh.cmd completely on Windows)
// ---------------------------------------------------------------------------

function findNodeBinary() {
  if (process.platform !== 'win32') return process.execPath;
  const env = process.env;
  const candidates = [
    path.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
    path.join(env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe'),
    path.join(env.APPDATA || '', 'npm', 'node.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  throw new Error('找不到 node.exe；请安装 Node.js MSI 安装器并确保在 Program Files\\nodejs');
}

const DESKTOP_APP = 'DeepSeek Harness';
const DESKTOP_CLI_REL = path.join(
  'resources', 'app.asar', 'dsh', 'node_modules',
  '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js',
);

function findDshBinJs(tried = []) {
  const env = process.env;
  const roots = [
    path.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node_modules'),
    path.join(env.APPDATA || '', 'npm', 'node_modules'),
    path.join(env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node_modules'),
    path.join(os.homedir(), '.npm-global', 'node_modules'),
  ].filter(Boolean);
  for (const root of roots) {
    const candidate = path.join(root, '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    tried.push(candidate);
    try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return null;
}

/** Official Desktop installer layout: DeepSeek Harness.exe + app.asar embedded CLI.
 *  Note: cliJs lives inside app.asar (an Electron virtual filesystem path), so
 *  plain fs.existsSync() on it is always false — check the real exe/asar files
 *  instead and derive the embedded CLI path from the official dsh.cmd layout. */
function findDesktopCli(tried = []) {
  if (process.platform !== 'win32') return null;
  const env = process.env;
  const bases = [
    path.join(env.LOCALAPPDATA || '', 'Programs', DESKTOP_APP),
    path.join(env.ProgramFiles || 'C:\\Program Files', DESKTOP_APP),
    path.join(env['ProgramFiles(x86)'] || '', DESKTOP_APP),
  ].filter(Boolean);
  for (const base of bases) {
    const exe = path.join(base, `${DESKTOP_APP}.exe`);
    const asar = path.join(base, 'resources', 'app.asar');
    const cliJs = path.join(base, DESKTOP_CLI_REL);
    tried.push(cliJs);
    try {
      if (fs.existsSync(exe) && fs.existsSync(asar)) return { exe, cliJs };
    } catch { /* ignore */ }
  }
  return null;
}

/** Returns { argv, env, mode } for spawning `dsh web` without any .cmd shim. */
export function buildLaunch(cfg) {
  const host = String(cfg.bindHost ?? '').trim();
  const port = Number(cfg.port);
  if (!isIPv4Literal(host) || isWildcardHost(host)) {
    throw new Error('请先在连接设置中选择一个具体的本机 IPv4 地址');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('端口必须是 1–65535 之间的整数');
  }
  const args = ['web', '--no-open', '--host', host, '--port', String(port)];
  const tried = [];

  // 1) Global npm install of @deepseek-ai/dsh (plain node.exe + bin.js).
  const binJs = findDshBinJs(tried);
  if (binJs) {
    return { argv: [findNodeBinary(), binJs, ...args], env: {}, mode: 'global-cli' };
  }

  // 2) Official Desktop bundle: run Electron itself as Node to read app.asar.
  //    This is what resources/runtime/cli/bin/dsh.cmd does, minus the .cmd hop.
  const desktop = findDesktopCli(tried);
  if (desktop) {
    return {
      argv: [desktop.exe, '--expose-internals', desktop.cliJs, ...args],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      mode: 'desktop-cli',
    };
  }

  throw new Error(
    `找不到可用的 dsh web CLI（已探测 ${tried.join('；')}）；请确认已安装官方 DSH 桌面端或全局安装 @deepseek-ai/dsh`,
  );
}

export function buildCommand(cfg) {
  return buildLaunch(cfg).argv;
}

function cleanEnv() {
  const env = process.env;
  // ELECTRON_RUN_AS_NODE is intentionally excluded: only buildLaunch() sets it,
  // and only when spawning the desktop-bundled CLI.
  const keep = [
    'PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR',
    'TEMP', 'TMP', 'DSH_HOME', 'LANG', 'TERM', 'COMSPEC', 'PATHEXT', 'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE', 'OS', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'HTTP_PROXY',
    'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  ];
  const out = {};
  for (const k of keep) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

// ---------------------------------------------------------------------------
// process & port identification
// ---------------------------------------------------------------------------

/**
 * Strict predicate: only accept a command line that really looks like the
 * official `dsh web` CLI, never an arbitrary node process that happens to
 * mention "web".
 */
export function looksLikeDshWeb(cmd) {
  const s = String(cmd ?? '');
  if (!s) return false;
  const tokens = s.match(/[^\s"']+|"[^"]*"|'[^']*'/g) ?? [];
  const clean = tokens.map((t) => t.replace(/^["']|["']$/g, ''));
  // `web` must be a standalone argument, never merely a substring of a
  // package name like `dsh-web-fast` or a flag like `--web`.
  const hasWebArg = clean.some((t) => t === 'web' || t === '--profile=web');
  if (!hasWebArg) return false;
  if (clean.includes('plugin')) return false;
  const hasBinJs = clean.some((t) => {
    const norm = t.replace(/\\/g, '/').toLowerCase();
    return /\/@deepseek-ai\/dsh\/lib\/bin\.(js|cjs|mjs)$/.test(norm);
  });
  if (hasBinJs) return true;
  // Official Desktop bundle: DeepSeek Harness.exe --expose-internals
  // <app.asar>/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js web ...
  const hasDesktopCli = clean.some((t) => {
    const norm = t.replace(/\\/g, '/').toLowerCase();
    return /\/@deepseek-ai\/dsh-desktop-host\/lib\/cli\.(js|cjs|mjs)$/.test(norm);
  });
  if (hasDesktopCli) {
    const hasHostExe = clean.some((t) => {
      const base = path.basename(t.replace(/\\/g, '/')).toLowerCase();
      return base === 'deepseek harness.exe';
    });
    if (hasHostExe && clean.includes('--expose-internals')) return true;
  }
  const hasDshExe = clean.some((t) => {
    const base = path.basename(t.replace(/\\/g, '/')).toLowerCase();
    return ['dsh', 'dsh.cmd', 'dsh.exe', 'dsh.ps1', 'dsh.bat', 'dsh.js', 'dsh.cjs', 'dsh.mjs'].includes(base);
  });
  if (!hasDshExe) return false;
  return !clean.some((t) => /^--profile=/.test(t) && t !== '--profile=web');
}

async function portListeners(host, port) {
  const out = [];
  if (process.platform === 'win32') {
    const r = await sh(systemBinary('netstat.exe'), ['-ano', '-p', 'tcp']);
    if (r.err) return out;
    const needle = `${host}:${port}`;
    for (const line of r.out.split(/\r?\n/)) {
      if (!/LISTENING/i.test(line)) continue;
      const m = line.trim().match(/^TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)$/i);
      if (!m) continue;
      if (m[1].toLowerCase() !== needle.toLowerCase()) continue;
      out.push({ pid: Number(m[2]), address: m[1] });
    }
    return out;
  }
  const r = await sh('lsof', ['-nP', `-iTCP@${host}:${port}`, '-sTCP:LISTEN', '-t']);
  if (!r.err) {
    for (const line of r.out.split(/\r?\n/)) {
      const pid = Number(line.trim());
      if (Number.isInteger(pid) && pid > 0) out.push({ pid, address: `${host}:${port}` });
    }
  }
  return out;
}

async function commandOfPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return '';
  if (process.platform === 'win32') {
    const ps = systemBinary('powershell.exe');
    const expr = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`;
    const r = await sh(ps, ['-NoProfile', '-NonInteractive', '-Command', expr], 8_000);
    return r.err ? '' : r.out.trim();
  }
  const r = await sh('ps', ['-p', String(pid), '-o', 'args='], 5_000);
  return r.err ? '' : r.out.trim();
}

function killPidSync(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return 'none';
  if (process.platform === 'win32') {
    const taskkill = systemBinary('taskkill.exe');
    for (const force of [false, true]) {
      const args = ['/PID', String(pid), '/T'];
      if (force) args.push('/F');
      const r = spawnSync(taskkill, args, { windowsHide: true, timeout: 10_000, encoding: 'utf8' });
      if (r.status === 0) return force ? 'taskkill-force' : 'taskkill';
    }
    return 'failed';
  }
  for (const sig of ['SIGTERM', 'SIGKILL']) {
    try { process.kill(-pid, sig); return sig; } catch { /* not a group leader */ }
    try { process.kill(pid, sig); return sig; } catch { /* gone */ }
  }
  return 'failed';
}

// ---------------------------------------------------------------------------
// default config & state
// ---------------------------------------------------------------------------

export function defaultConfig(overrides = {}) {
  const saved = readJson(CONFIG_FILE, { bindHost: null, port: 3080, allowForeignTakeover: true });
  return {
    bindHost: overrides.bindHost ?? saved.bindHost ?? null,
    port: Number(overrides.port ?? saved.port ?? 3080),
    allowForeignTakeover: overrides.allowForeignTakeover ?? saved.allowForeignTakeover ?? true,
    readyTimeoutMs: Number(overrides.readyTimeoutMs ?? 30_000),
  };
}

function instanceState() {
  return readJson(INSTANCE_FILE, { pid: null, bindHost: null, port: null, url: null, startedAt: null });
}

function saveConfig(patch) {
  const cfg = defaultConfig(patch);
  if (patch.bindHost !== undefined) cfg.bindHost = patch.bindHost ? String(patch.bindHost).trim() : null;
  if (patch.port !== undefined) cfg.port = Number(patch.port);
  if (patch.allowForeignTakeover !== undefined) cfg.allowForeignTakeover = Boolean(patch.allowForeignTakeover);
  writeJson(CONFIG_FILE, {
    bindHost: cfg.bindHost,
    port: cfg.port,
    allowForeignTakeover: cfg.allowForeignTakeover,
  });
  return cfg;
}

/**
 * Extract the ready URL from the CURRENT startup block only, optionally
 * restricted to a specific bind host. The log is persistent across restarts,
 * so anything before the last `===== [...] start ...` separator belongs to a
 * previous instance and must never supply a stale IP or token.
 */
export function parseTokenUrl(text, expectedHost = null) {
  const raw = String(text ?? '');
  const parts = raw.split(START_SEPARATOR_RE);
  const scope = parts.length > 1 ? parts[parts.length - 1] : raw;
  const re = new RegExp(READY_URL_RE.source, 'gm');
  const want = expectedHost ? String(expectedHost).trim().toLowerCase() : null;
  let found = null;
  let m;
  while ((m = re.exec(scope)) !== null) {
    const candidate = m[1];
    if (!want) { found = candidate; continue; }
    if (urlMatchesHost(candidate, want)) found = candidate;
  }
  return found;
}

function appendLogSeparator(host, port) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(WEB_LOG, `\n===== [${nowIso()}] start ${host}:${port} =====\n`, 'utf8');
  } catch (e) {
    logPlugin(`无法写入 WebUI 日志: ${e?.message ?? e}`, 'error');
  }
}

// ---------------------------------------------------------------------------
// lifecycle: start / stop / restart
// ---------------------------------------------------------------------------

async function startWeb(cfg, options = {}) {
  let launch;
  try {
    launch = buildLaunch(cfg);
  } catch (e) {
    const detail = e?.message ?? String(e);
    logPlugin(`启动失败（命令构造）: ${detail}`, 'error');
    return { action: 'start', ok: false, state: 'failed', reason: 'bad-config', detail };
  }
  const cmd = launch.argv;

  const host = cfg.bindHost;
  const port = cfg.port;
  const candidates = listCandidates();
  if (!candidates.some((c) => c.ip === host)) {
    const detail = `IP ${host} 不在当前本机网卡上；请刷新网卡并重新选择`;
    logPlugin(`启动失败: ${detail}`, 'error');
    return { action: 'start', ok: false, state: 'failed', reason: 'address-not-local', detail };
  }

  const listeners = await portListeners(host, port);
  if (listeners.length) {
    const listener = listeners[0];
    const inst = instanceState();
    const command = await commandOfPid(listener.pid);
    const recognized = looksLikeDshWeb(command);
    if (inst.pid === listener.pid || (cfg.allowForeignTakeover && recognized)) {
      const log = tailText(WEB_LOG);
      const url = parseTokenUrl(log, host);
      if (url) {
        const state = { pid: listener.pid, bindHost: host, port, url, startedAt: inst.startedAt ?? nowIso() };
        writeJson(INSTANCE_FILE, state);
        logPlugin(`启动成功: 接管已运行实例 pid=${listener.pid}, ${host}:${port}`);
        return { action: 'start', ok: true, state: 'running', alreadyRunning: true, ...state };
      }
      await stopWeb(cfg, { pid: listener.pid, reason: 'restart-on-host-change' });
    } else {
      const detail = `端口 ${host}:${port} 已被 PID ${listener.pid} 占用（不是可识别的 dsh web），未接管`;
      logPlugin(detail, 'error');
      return { action: 'start', ok: false, state: 'foreign', reason: 'port-in-use', detail, pid: listener.pid, command };
    }
  }

  appendLogSeparator(host, port);
  let fd;
  try {
    fd = fs.openSync(WEB_LOG, 'a');
  } catch (e) {
    const detail = `无法打开日志文件 ${WEB_LOG}: ${e?.message ?? e}`;
    logPlugin(detail, 'error');
    return { action: 'start', ok: false, state: 'failed', reason: 'log-open-failed', detail };
  }

  let child;
  try {
    child = spawn(cmd[0], cmd.slice(1), {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
      env: { ...cleanEnv(), ...launch.env },
      cwd: os.homedir(),
    });
  } catch (e) {
    fs.closeSync(fd);
    const detail = `spawn 失败: ${e?.message ?? e}`;
    logPlugin(detail, 'error');
    return { action: 'start', ok: false, state: 'failed', reason: 'spawn-failed', detail };
  }
  try { child.unref(); } catch { /* ignore */ }
  fs.closeSync(fd);

  const state = { pid: child.pid ?? null, bindHost: host, port, url: null, startedAt: nowIso() };
  writeJson(INSTANCE_FILE, state);

  const waitMs = Math.max(5_000, Math.min(120_000, Number(options.waitMs ?? cfg.readyTimeoutMs)));
  const deadline = Date.now() + waitMs;
  let spawnError = null;
  let exitInfo = null;
  child.on('error', (e) => { spawnError = e; });
  child.on('exit', (code, signal) => { exitInfo = { code, signal }; });

  let url = null;
  while (Date.now() < deadline) {
    if (spawnError) break;
    const log = tailText(WEB_LOG);
    url = parseTokenUrl(log, host);
    if (url) break;
    if (exitInfo) break;
    await new Promise((r) => setTimeout(r, 350));
  }

  if (url) {
    const ready = { pid: state.pid, bindHost: host, port, url, startedAt: state.startedAt };
    writeJson(INSTANCE_FILE, ready);
    logPlugin(`启动成功: pid=${ready.pid}, ${host}:${port}`);
    return { action: 'start', ok: true, state: 'running', ...ready };
  }

  const logTail = tailText(WEB_LOG).slice(-2500);
  const detail = spawnError
    ? `spawn 错误: ${spawnError.message}`
    : exitInfo
      ? `dsh web 进程提前退出（code=${exitInfo.code}, signal=${exitInfo.signal}）：${logTail || '无日志'}`
      : `等待 ${waitMs}ms 未发现 token 地址：${logTail || '无日志'}`;
  logPlugin(`启动失败: ${detail}`);
  return { action: 'start', ok: false, state: 'failed', reason: exitInfo ? 'exited' : 'ready-timeout', detail, pid: state.pid };
}

async function stopWeb(cfg, options = {}) {
  const inst = instanceState();
  const pid = options.pid ?? inst.pid;
  const host = options.host ?? inst.bindHost ?? cfg.bindHost;
  const port = options.port ?? inst.port ?? cfg.port;

  let target = pid;
  let command = '';
  if (target) {
    command = await commandOfPid(target);
    if (command && !looksLikeDshWeb(command) && target !== inst.pid) {
      const detail = `PID ${target} 命令行不匹配 dsh web，拒绝停止`;
      logPlugin(detail, 'error');
      return { action: 'stop', ok: false, state: 'foreign', reason: 'pid-mismatch', detail, pid: target };
    }
  } else if (host && port) {
    const listeners = await portListeners(host, port);
    if (listeners.length && cfg.allowForeignTakeover) {
      const candidate = listeners[0];
      command = await commandOfPid(candidate.pid);
      if (looksLikeDshWeb(command)) target = candidate.pid;
    }
  }

  let killMethod = 'none';
  if (target) killMethod = killPidSync(target);
  // Wait briefly for the port to be released
  if (host && port && target) {
    for (let i = 0; i < 15; i++) {
      const left = await portListeners(host, port);
      if (!left.some((x) => x.pid === target)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  writeJson(INSTANCE_FILE, { pid: null, bindHost: inst.bindHost, port: inst.port, url: null, startedAt: null });
  logPlugin(`停止 WebUI: pid=${target ?? 'none'}, method=${killMethod}`);
  return { action: 'stop', ok: killMethod !== 'failed', state: 'stopped', pid: target, killMethod };
}

async function statusOf(cfg) {
  const candidates = listCandidates();
  const inst = instanceState();
  let pid = inst.pid;
  let listener = null;
  if (inst.bindHost && inst.port) {
    const list = await portListeners(inst.bindHost, inst.port);
    listener = list[0] ?? null;
  }
  const command = pid || listener?.pid ? await commandOfPid(pid || listener.pid) : '';
  const running = Boolean(listener && (pid === listener.pid || (cfg.allowForeignTakeover && looksLikeDshWeb(command))));
  const current = candidates.find((c) => c.ip === (inst.bindHost ?? cfg.bindHost));
  const configHostValid = Boolean(cfg.bindHost) && candidates.some((c) => c.ip === cfg.bindHost);
  const failure = extractFailure(tailText(PLUGIN_LOG));
  return {
    plugin: PLUGIN_ID,
    state: running ? 'running' : 'stopped',
    config: { bindHost: cfg.bindHost, port: cfg.port, allowForeignTakeover: cfg.allowForeignTakeover },
    instance: { ...inst, url: urlMatchesHost(inst.url, inst.bindHost) ? inst.url : null, running },
    configHostValid,
    currentInterface: current ? { name: current.name, tag: current.tag, ip: current.ip } : null,
    listener: listener ?? null,
    command,
    candidates,
    failure,
    stateDir: STATE_DIR,
  };
}

// ---------------------------------------------------------------------------
// loopback + same-origin HTTP fence (same model as official Desktop shell)
// ---------------------------------------------------------------------------

function isLoopbackAddr(addr) {
  if (!addr) return false;
  const a = String(addr).toLowerCase();
  return a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.') || a.startsWith('::ffff:127.');
}

function hostNameOf(hostHeader) {
  if (!hostHeader) return '';
  const trimmed = hostHeader.trim();
  const bracket = trimmed.lastIndexOf(']');
  if (trimmed.startsWith('[') && bracket !== -1) return trimmed.slice(1, bracket);
  const colon = trimmed.lastIndexOf(':');
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
}

function sendJson(res, status, data) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function fenceOk(req, res) {
  const remote = req.socket?.remoteAddress ?? '';
  if (!isLoopbackAddr(remote)) {
    sendJson(res, 403, { error: 'non-loopback connection' });
    return false;
  }
  const hostHeader = req.headers.host ?? '';
  if (!isLoopbackAddr(hostNameOf(hostHeader))) {
    sendJson(res, 403, { error: 'untrusted host header' });
    return false;
  }
  if (req.method === 'POST') {
    const source = req.headers.origin ?? req.headers.referer ?? '';
    let allowed = source === '';
    if (!allowed) {
      try {
        const url = new URL(source);
        allowed = url.protocol === 'dsh-desktop:' || url.host === hostHeader;
      } catch { allowed = false; }
    }
    if (!allowed) {
      logPlugin(`拒绝跨 origin POST: ${source}`, 'error');
      sendJson(res, 403, { error: 'cross-origin request refused' });
      return false;
    }
  }
  return true;
}

function mountRoutes(ctx, cfg) {
  return ctx.inject(['webServer'], (injected) => {
    let webServer;
    try {
      webServer = injected?.webServer ?? injected?.get?.('webServer') ?? ctx.get('webServer');
    } catch {
      webServer = ctx.get('webServer');
    }
    if (!webServer || typeof webServer.register !== 'function') return;

    const wrapped = (handler) => async (req, res) => {
      if (!fenceOk(req, res)) return;
      try {
        await handler(req, res);
      } catch (err) {
        const message = err?.message ?? String(err);
        logPlugin(`API 异常 ${req.method} ${req.url}: ${message}`, 'error');
        sendJson(res, 500, { error: message });
      }
    };

    const readBody = (req) => new Promise((resolve) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 8_192) { raw = ''; req.destroy(); resolve({}); }
      });
      req.on('end', () => {
        if (!raw) return resolve({});
        try { resolve(JSON.parse(raw)); } catch { resolve({}); }
      });
      req.on('error', () => resolve({}));
      req.on('close', () => resolve({}));
    });

    const routes = [
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/health`,
        handler: wrapped(async (_req, res) => sendJson(res, 200, { ok: true, plugin: PLUGIN_ID })),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/status`,
        handler: wrapped(async (_req, res) => sendJson(res, 200, await statusOf(cfg))),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/candidates`,
        handler: wrapped(async (_req, res) => sendJson(res, 200, { candidates: listCandidates() })),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/config`,
        handler: wrapped(async (req, res) => {
          if (req.method === 'POST') {
            const body = await readBody(req);
            const patch = {};
            if (body.bindHost !== undefined) patch.bindHost = body.bindHost || null;
            if (body.port !== undefined) patch.port = Number(body.port);
            if (body.allowForeignTakeover !== undefined) patch.allowForeignTakeover = Boolean(body.allowForeignTakeover);
            Object.assign(cfg, saveConfig(patch));
          }
          const st = await statusOf(cfg);
          sendJson(res, 200, { config: st.config, needsRestart: st.state === 'running' });
        }),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/start`,
        handler: wrapped(async (req, res) => {
          const body = await readBody(req);
          if (body.bindHost !== undefined || body.port !== undefined) {
            const patch = {};
            if (body.bindHost !== undefined) patch.bindHost = body.bindHost || null;
            if (body.port !== undefined) patch.port = Number(body.port);
            Object.assign(cfg, saveConfig(patch));
          }
          sendJson(res, 200, await startWeb(cfg, body));
        }),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/stop`,
        handler: wrapped(async (_req, res) => sendJson(res, 200, await stopWeb(cfg))),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/restart`,
        handler: wrapped(async (req, res) => {
          const body = await readBody(req);
          if (body.bindHost !== undefined || body.port !== undefined) {
            const patch = {};
            if (body.bindHost !== undefined) patch.bindHost = body.bindHost || null;
            if (body.port !== undefined) patch.port = Number(body.port);
            Object.assign(cfg, saveConfig(patch));
          }
          const stopped = await stopWeb(cfg);
          if (!stopped.ok) return sendJson(res, 200, { action: 'restart', ok: false, state: 'failed', detail: stopped.detail });
          sendJson(res, 200, await startWeb(cfg, body));
        }),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/logs`,
        handler: wrapped(async (_req, res) => sendJson(res, 200, {
          web: tailText(WEB_LOG),
          plugin: tailText(PLUGIN_LOG),
        })),
      },
      {
        kind: 'exact', path: `${ROUTE_ROOT}/api/clear-logs`,
        handler: wrapped(async (req, res) => {
          const body = await readBody(req);
          const which = body?.which === 'plugin' ? PLUGIN_LOG : WEB_LOG;
          try { fs.writeFileSync(which, '', 'utf8'); } catch (e) { logPlugin(`清空日志失败: ${e?.message ?? e}`, 'error'); }
          sendJson(res, 200, { ok: true });
        }),
      },
    ];

    const disposers = routes.map((route) => webServer.register(route));
    return () => {
      for (const dispose of disposers) {
        try { dispose(); } catch { /* already gone */ }
      }
    };
  });
}

// ---------------------------------------------------------------------------
// plugin entry — uninstall/dispose stops the managed WebUI and frees the port
// ---------------------------------------------------------------------------

export const inject = [];

export function apply(ctx, config) {
  const cfg = defaultConfig(config);
  let disposed = false;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    // Synchronous: Cordis does not await async dispose, and the host may exit
    // immediately after uninstall.
    const inst = instanceState();
    const pid = inst.pid;
    if (pid) {
      const method = killPidSync(pid);
      logPlugin(`插件卸载/停用，停止 WebUI: pid=${pid}, method=${method}`);
    }
    try {
      writeJson(INSTANCE_FILE, { pid: null, bindHost: inst.bindHost, port: inst.port, url: null, startedAt: null });
    } catch { /* best effort */ }
  };

  try {
    ctx.effect(() => mountRoutes(ctx, cfg), `${PLUGIN_ID}: routes`);
    // Register cleanup through effect as well as returning it: Cordis always
    // runs effect disposers on unload, and `disposed` makes it idempotent.
    ctx.effect(() => () => cleanup(), `${PLUGIN_ID}: stop-on-uninstall`);
  } catch (e) {
    logPlugin(`挂载路由失败: ${e?.message ?? e}`, 'error');
  }

  return cleanup;
}
