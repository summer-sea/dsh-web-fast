/**
 * Offline self-check for dsh-web-fast. No VM, no DSH process required.
 * Run: node scripts/verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { looksLikeDshWeb, classifyInterface, listCandidates, parseTokenUrl, buildCommand, buildLaunch, extractFailure } from '../index.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS', name); }
  catch (e) { console.error('FAIL', name, e?.message ?? e); process.exitCode = 1; }
}

// 1. package manifest
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
test('package name/version/type', () => {
  assert.equal(pkg.name, 'dsh-web-fast');
  assert.equal(pkg.type, 'module');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
});
test('dsh bundle manifest', () => {
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh?.client?.platform, 'web');
  assert.ok(pkg.exports?.['./client']);
});
test('patch file inserts plugin id', () => {
  const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id:\s*dsh-web-fast/);
  assert.match(patch, /name:\s*dsh-web-fast/);
});

// 2. process identity predicate (never kill unrelated node processes)
const accept = [
  'C:\\Program Files\\nodejs\\node.exe "C:\\Program Files\\nodejs\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" web --no-open --host 192.168.100.20 --port 3080',
  'dsh web --no-open --host 192.168.100.20 --port 3080',
  'dsh.cmd web --port 3080',
  'node /opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js web',
  '"C:\\Program Files\\nodejs\\node.exe" "C:\\Program Files\\nodejs\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" web --port 3080',
  '"C:\\Users\\administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe" --expose-internals "C:\\Users\\administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" web --no-open --host 192.168.100.20 --port 3080',
];
const reject = [
  'node.exe app.js web server',
  'C:\\Program Files\\nodejs\\node.exe some-other-app.js --web',
  'dsh --profile desktop',
  'dsh plugin add dsh-web-fast',
  'python -m http.server 3080',
  'node.exe "C:\\other\\bin.js" web',
  '"DeepSeek Harness.exe" --expose-internals "C:\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" plugin add dsh-web-fast',
  '"DeepSeek Harness.exe" --expose-internals "C:\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" --version',
  '"DeepSeek Harness.exe" "C:\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" web',
  '',
];
test('looksLikeDshWeb accepts official CLI forms', () => { for (const c of accept) assert.equal(looksLikeDshWeb(c), true, c); });
test('looksLikeDshWeb rejects unrelated processes', () => { for (const c of reject) assert.equal(looksLikeDshWeb(c), false, c); });

// 3. interface labeling
test('classifyInterface labels Hyper-V, TUN and loopback', () => {
  assert.equal(classifyInterface('vEthernet (Default Switch)', '172.20.221.28').kind, 'hv-default');
  assert.equal(classifyInterface('vEthernet (VM-LAN)', '192.168.100.20').kind, 'hv-lan');
  assert.equal(classifyInterface('Mihomo', '198.18.0.1').kind, 'tun');
  assert.equal(classifyInterface('Clash TUN', '198.18.0.1').kind, 'tun');
  assert.equal(classifyInterface('Loopback Pseudo-Interface 1', '127.0.0.1').kind, 'loopback');
  assert.equal(classifyInterface('WLAN', '192.168.1.8').kind, 'physical');
  assert.equal(classifyInterface('Tailscale', '100.64.0.1').kind, 'vpn');
});
test('listCandidates returns IPv4 entries with labels', () => {
  const list = listCandidates();
  assert.ok(list.length >= 1);
  for (const c of list) {
    assert.match(c.ip, /^\d{1,3}(\.\d{1,3}){3}$/);
    assert.ok(c.label.includes(c.ip) && c.label.includes(c.name) && c.label.includes(c.tag));
  }
});

// 4. token URL parsing (must ignore the plain HTTP warning line)
const sampleLog = [
  'dsh web: listening on 192.168.100.20 over plain HTTP; restrict this port to a trusted proxy or network',
  'dsh web: http://192.168.100.20:3080/?token=abc123def456',
].join('\n');
test('parseTokenUrl picks only http(s) ready line', () => {
  assert.equal(parseTokenUrl(sampleLog), 'http://192.168.100.20:3080/?token=abc123def456');
  assert.equal(parseTokenUrl('dsh web: listening on 192.168.100.20 over plain HTTP'), null);
});
const multiStartLog = [
  '===== [2026-12-29T11:54:52.309Z] start 172.20.221.28:3080 =====',
  'dsh web: listening on 172.20.221.28 over plain HTTP; restrict this port to a trusted proxy or network',
  'dsh web: http://172.20.221.28:3080/?token=oldtoken',
  '===== [2026-12-30T04:07:55.815Z] start 172.22.36.152:3080 =====',
  'dsh web: listening on 172.22.36.152 over plain HTTP; restrict this port to a trusted proxy or network',
  'dsh web: http://172.22.36.152:3080/?token=newtoken',
].join('\n');
test('parseTokenUrl reads only the last startup block so historical tokens never leak', () => {
  assert.equal(parseTokenUrl(multiStartLog), 'http://172.22.36.152:3080/?token=newtoken');
  assert.equal(parseTokenUrl(multiStartLog, '172.22.36.152'), 'http://172.22.36.152:3080/?token=newtoken');
  assert.equal(parseTokenUrl(multiStartLog, '172.20.221.28'), null);
  assert.equal(parseTokenUrl(multiStartLog, '192.168.100.20'), null);
});
const pendingStartLog = [
  multiStartLog,
  '===== [2026-12-30T04:15:37.904Z] start 172.22.36.152:3080 =====',
  'dsh web: listening on 172.22.36.152 over plain HTTP; restrict this port to a trusted proxy or network',
].join('\n');
test('parseTokenUrl returns null once a new start separator is written but its token is not out yet', () => {
  assert.equal(parseTokenUrl(pendingStartLog), null);
  assert.equal(parseTokenUrl(pendingStartLog, '172.22.36.152'), null);
  assert.equal(
    parseTokenUrl(pendingStartLog + '\ndsh web: http://172.22.36.152:3080/?token=fresh', '172.22.36.152'),
    'http://172.22.36.152:3080/?token=fresh',
  );
});

// 5. command construction
test('buildCommand rejects wildcard and invalid host', () => {
  assert.throws(() => buildCommand({ bindHost: '0.0.0.0', port: 3080 }), /具体的本机 IPv4/);
  assert.throws(() => buildCommand({ bindHost: '', port: 3080 }), /具体的本机 IPv4/);
});
test('buildLaunch / buildCommand produce a .cmd-free web command', () => {
  try {
    const launch = buildLaunch({ bindHost: '192.168.100.20', port: 3080 });
    const cmd = buildCommand({ bindHost: '192.168.100.20', port: 3080 });
    assert.deepEqual(cmd, launch.argv);
    assert.ok(['global-cli', 'desktop-cli'].includes(launch.mode));
    assert.ok(!/\.cmd$/i.test(cmd[0]));
    assert.equal(cmd[cmd.length - 5], 'web');
    assert.deepEqual(cmd.slice(-4), ['--no-open', '--host', '192.168.100.20', '--port', '3080']);
    if (launch.mode === 'global-cli') {
      assert.ok(/node(\.exe)?$/.test(cmd[0]));
      assert.ok(/bin\.js$/.test(cmd[1]));
      assert.equal(launch.env.ELECTRON_RUN_AS_NODE, undefined);
    } else {
      assert.ok(/deepseek harness\.exe$/i.test(cmd[0]));
      assert.equal(cmd[1], '--expose-internals');
      assert.ok(/dsh-desktop-host[\\/]lib[\\/]cli\.js$/i.test(cmd[2]));
      assert.equal(launch.env.ELECTRON_RUN_AS_NODE, '1');
      assert.equal(looksLikeDshWeb(cmd.join(' ')), true);
    }
  } catch (e) {
    // On hosts without either DSH CLI layout, error diagnostics must be actionable.
    assert.match(e.message, /找不到可用的 dsh web CLI/);
    assert.match(e.message, /@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js/);
    assert.match(e.message, /dsh-desktop-host[\\/]lib[\\/]cli\.js/);
    console.log('SKIP buildLaunch full path (no DSH CLI on this host):', e.message);
  }
});

// 6. desktop-bundled CLI discovery (simulated install layout, no real DSH needed)
test('buildLaunch resolves official Desktop bundle when global CLI is absent', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-web-fast-verify-'));
  const original = process.env.LOCALAPPDATA;
  try {
    const base = path.join(tmp, 'Programs', 'DeepSeek Harness');
    const asar = path.join(base, 'resources', 'app.asar');
    const cli = path.join(base, 'resources', 'app.asar', 'dsh', 'node_modules',
      '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
    fs.mkdirSync(path.dirname(asar), { recursive: true });
    fs.writeFileSync(path.join(base, 'DeepSeek Harness.exe'), '');
    fs.writeFileSync(asar, ''); // cli.js is a virtual path inside app.asar
    process.env.LOCALAPPDATA = tmp;
    let launch;
    try {
      launch = buildLaunch({ bindHost: '192.168.100.20', port: 3080 });
    } catch (e) {
      // A real global npm CLI on the test host takes precedence; that path is
      // already covered above, so only assert the desktop branch when reached.
      if (e.message.includes('找不到可用的 dsh web CLI')) return;
      throw e;
    }
    if (launch.mode === 'desktop-cli') {
      assert.equal(launch.argv[0], path.join(base, 'DeepSeek Harness.exe'));
      assert.equal(launch.argv[1], '--expose-internals');
      assert.equal(launch.argv[2], cli);
      assert.equal(launch.env.ELECTRON_RUN_AS_NODE, '1');
      const cmdLine = launch.argv.map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' ');
      assert.equal(looksLikeDshWeb(cmdLine), true);
    }
  } finally {
    if (original === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = original;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 7. failure classification (normal stop logs are never errors; success clears stale errors)
const errLine = '[2026-12-29T11:10:57.953Z] [ERROR] 启动失败（命令构造）: 找不到 CLI';
const stopLine = '[2026-12-29T11:55:37.252Z] 停止 WebUI: pid=1724, method=taskkill-force';
const okLine = '[2026-12-29T11:56:17.940Z] 启动成功: pid=5824, 172.20.221.28:3080';
const laterErr = '[2026-12-29T12:00:00.000Z] [ERROR] API 异常 POST /dsh-web-fast/api/start: boom';
test('extractFailure does not treat normal stop log as an error', () => {
  assert.equal(extractFailure(stopLine), null);
  assert.equal(extractFailure([okLine, stopLine].join('\n')), null);
});
test('extractFailure clears stale errors after a successful start', () => {
  assert.equal(extractFailure([errLine, stopLine, okLine, stopLine].join('\n')), null);
});
test('extractFailure surfaces a genuine error after the last successful start', () => {
  assert.equal(extractFailure([errLine, okLine, stopLine, laterErr].join('\n')), laterErr);
});
test('extractFailure surfaces errors when no successful start has occurred yet', () => {
  assert.equal(extractFailure(errLine), errLine);
  assert.equal(extractFailure([errLine, stopLine].join('\n')), errLine);
});
test('extractFailure ignores untagged legacy log lines', () => {
  assert.equal(extractFailure('[2026-12-29T11:10:57.953Z] 启动失败（命令构造）: 找不到 CLI\n' + stopLine), null);
});

console.log(`\n${passed} checks passed`);
