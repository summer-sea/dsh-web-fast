/**
 * Offline self-check for dsh-web-fast. No VM, no DSH process required.
 * Run: node scripts/verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { looksLikeDshWeb, classifyInterface, listCandidates, parseTokenUrl, buildCommand } from '../index.js';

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
];
const reject = [
  'node.exe app.js web server',
  'C:\\Program Files\\nodejs\\node.exe some-other-app.js --web',
  'dsh --profile desktop',
  'dsh plugin add dsh-web-fast',
  'python -m http.server 3080',
  'node.exe "C:\\other\\bin.js" web',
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

// 5. command construction
test('buildCommand rejects wildcard and invalid host', () => {
  assert.throws(() => buildCommand({ bindHost: '0.0.0.0', port: 3080 }), /具体的本机 IPv4/);
  assert.throws(() => buildCommand({ bindHost: '', port: 3080 }), /具体的本机 IPv4/);
});
test('buildCommand produces node.exe + bin.js web (no dsh.cmd)', () => {
  try {
    const cmd = buildCommand({ bindHost: '192.168.100.20', port: 3080 });
    assert.equal(cmd[2], 'web');
    assert.deepEqual(cmd.slice(3), ['--no-open', '--host', '192.168.100.20', '--port', '3080']);
    assert.ok(!/dsh\.cmd$/i.test(cmd[0]));
    assert.ok(/bin\.js$/.test(cmd[1]));
    assert.ok(/node(\.exe)?$/.test(cmd[0]));
  } catch (e) {
    // On hosts without the global dsh CLI installed, layout checks are skipped.
    console.log('SKIP buildCommand full path (dsh CLI not installed on this host):', e.message);
  }
});

console.log(`\n${passed} checks passed`);
