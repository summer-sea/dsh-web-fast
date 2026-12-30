/**
 * Client half of dsh-web-fast.
 *
 * Registers a sidebar icon + central panel:
 *   - connection settings: labelled IPv4 candidates (no default selection),
 *     editable port, refresh network interfaces;
 *   - start / stop / restart / restart-with-new-address buttons;
 *   - current access URL card with copy + open buttons;
 *   - WebUI log & plugin log tabs, each with copy-all and clear buttons.
 *
 * All panel requests go to loopback, same-origin routes under /dsh-web-fast/api.
 */

window.__ModuleLoader__.load({
  id: 'dsh-web-fast',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ROOT = 'dsh-web-fast/api';

    const S = {
      wrap: { padding: '20px 24px', maxWidth: 960, margin: '0 auto', fontFamily: 'inherit', color: 'inherit' },
      head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 },
      h1: { fontSize: 20, fontWeight: 600, margin: 0 },
      sub: { fontSize: 12, opacity: 0.72, marginTop: 4 },
      card: {
        border: '1px solid var(--dsw-alias-border, rgba(128,128,128,0.28))',
        borderRadius: 10, padding: 14, marginBottom: 14,
        background: 'var(--dsw-alias-bg-2, rgba(128,128,128,0.05))',
      },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      label: { fontSize: 12, opacity: 0.78, marginBottom: 6, display: 'block' },
      input: {
        padding: '6px 10px', borderRadius: 6, fontSize: 13,
        border: '1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-1, transparent)', color: 'inherit',
      },
      btn: {
        padding: '7px 13px', borderRadius: 6, fontSize: 13, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-2, rgba(128,128,128,0.08))', color: 'inherit',
      },
      btnPrimary: {
        padding: '7px 14px', borderRadius: 6, fontSize: 13, cursor: 'pointer',
        border: '1px solid transparent', background: 'var(--dsw-alias-primary, #2f6fed)', color: '#fff',
      },
      btnDanger: {
        padding: '7px 14px', borderRadius: 6, fontSize: 13, cursor: 'pointer',
        border: '1px solid rgba(220,60,60,0.5)', background: 'rgba(220,60,60,0.14)', color: 'inherit',
      },
      badge: (color) => ({
        display: 'inline-block', padding: '3px 9px', borderRadius: 999, fontSize: 12,
        background: color, color: '#fff', fontWeight: 600,
      }),
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, wordBreak: 'break-all' },
      pre: {
        margin: 0, padding: 12, borderRadius: 8, maxHeight: 340, overflow: 'auto',
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12,
        lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
        background: 'var(--dsw-alias-bg-1, rgba(0,0,0,0.12))', color: 'inherit',
      },
      err: {
        marginTop: 10, padding: 10, borderRadius: 6, fontSize: 12,
        background: 'rgba(220,60,60,0.12)', border: '1px solid rgba(220,60,60,0.35)',
      },
      hint: { fontSize: 12, opacity: 0.72, marginTop: 8, lineHeight: 1.5 },
    };

    async function api(path, method = 'GET', body) {
      const res = await fetch(`${ROOT}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
      return data;
    }

    async function copyText(text, onDone) {
      try {
        await navigator.clipboard.writeText(text);
        onDone('已复制');
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          onDone('已复制');
        } catch {
          onDone('复制失败，请手动选中复制');
        }
      }
    }

    function PanelIcon({ size = 20 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      },
        h('rect', { x: 2, y: 3, width: 20, height: 14, rx: 2 }),
        h('path', { d: 'M8 21h8M12 17v4' }),
        h('path', { d: 'M9 10l3-3 3 3M12 7v6' }),
      );
    }

    function Panel() {
      const [status, setStatus] = React.useState(null);
      const [selectedHost, setSelectedHost] = React.useState('');
      const [port, setPort] = React.useState('3080');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState('');
      const [tab, setTab] = React.useState('web');
      const [logs, setLogs] = React.useState({ web: '', plugin: '' });

      const flash = (msg) => { setNotice(msg); setTimeout(() => setNotice(''), 4000); };

      const refresh = React.useCallback(async () => {
        try {
          const st = await api('/status');
          setStatus(st);
          setSelectedHost((prev) => {
            if (prev && st.candidates.some((c) => c.ip === prev)) return prev;
            const saved = st.config.bindHost;
            return saved && st.candidates.some((c) => c.ip === saved) ? saved : '';
          });
          setPort(String(st.config.port ?? 3080));
        } catch (e) {
          flash(`读取状态失败: ${e.message}`);
        }
      }, []);

      const loadLogs = React.useCallback(async () => {
        try { setLogs(await api('/logs')); } catch { /* ignore */ }
      }, []);

      React.useEffect(() => {
        refresh();
        const id = setInterval(refresh, 3000);
        return () => clearInterval(id);
      }, [refresh]);

      React.useEffect(() => {
        if (tab === 'web' || tab === 'plugin') loadLogs();
      }, [tab, loadLogs]);

      const run = async (path, body) => {
        setBusy(true);
        try {
          const result = await api(path, 'POST', body);
          if (result?.detail) flash(result.detail);
          else if (result?.state === 'running') flash('WebUI 已启动');
          else if (result?.state === 'stopped') flash('WebUI 已停止，端口已释放');
          await refresh();
          await loadLogs();
        } catch (e) {
          flash(`操作失败: ${e.message}`);
          await refresh();
        } finally {
          setBusy(false);
        }
      };

      const cfgChanged = status && (
        (selectedHost || null) !== (status.config.bindHost || null) ||
        Number(port) !== Number(status.config.port)
      );
      const running = status?.state === 'running';
      const canStart = Boolean(selectedHost) && Number(port) >= 1 && Number(port) <= 65535;

      const chosen = status?.candidates?.find((c) => c.ip === selectedHost);
      const currentIface = running ? status?.currentInterface : chosen;

      return h('div', { style: S.wrap },
        h('div', { style: S.head },
          h('div', null,
            h('h1', { style: S.h1 }, 'Web 快速启动'),
            h('div', { style: S.sub }, '官方 dsh web · 隐藏窗口运行 · 卸载插件自动停止并释放端口'),
          ),
          h('button', { style: S.btn, onClick: refresh, disabled: busy }, '刷新状态'),
        ),

        notice ? h('div', { style: S.err }, notice) : null,

        // status card
        h('div', { style: S.card },
          h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 10 } },
            h('div', { style: S.row },
              h('span', null, '状态：'),
              h('span', {
                style: S.badge(running ? '#1a9d54' : '#6c757d'),
              }, running ? '运行中' : '已停止'),
              running && status?.instance?.pid
                ? h('span', { style: S.mono }, `PID ${status.instance.pid}`)
                : null,
            ),
            currentIface
              ? h('span', { style: S.hint, marginTop: 0 }, `绑定：${currentIface.ip} · ${currentIface.name}（${currentIface.tag}）`)
              : null,
          ),
          h('div', { style: S.row },
            h('button', {
              style: S.btnPrimary, disabled: busy || !canStart || running,
              onClick: () => run('/start', { bindHost: selectedHost, port: Number(port) }),
            }, '启动'),
            h('button', {
              style: S.btnDanger, disabled: busy || !running,
              onClick: () => run('/stop', {}),
            }, '停止'),
            h('button', {
              style: S.btn, disabled: busy || !canStart || !running || !cfgChanged,
              onClick: () => run('/restart', { bindHost: selectedHost, port: Number(port) }),
            }, '重启到新地址'),
            h('button', {
              style: S.btn, disabled: busy || !canStart || !running || cfgChanged,
              onClick: () => run('/restart', {}),
            }, '重启'),
          ),
          status?.failure
            ? h('div', { style: S.err },
                h('div', { style: S.mono }, status.failure),
                h('button', {
                  style: { ...S.btn, marginTop: 8 },
                  onClick: () => copyText(status.failure, flash),
                }, '复制错误'),
              )
            : null,
        ),

        // connection settings
        h('div', { style: S.card },
          h('span', { style: S.label }, '连接设置（手动选择绑定 IP，无默认）'),
          h('div', { style: S.row },
            h('select', {
              style: { ...S.input, minWidth: 420, flex: '1 1 320px' },
              value: selectedHost,
              onChange: (e) => setSelectedHost(e.target.value),
            }, [
              h('option', { key: '', value: '' }, '— 请选择绑定 IP —'),
              ...(status?.candidates ?? []).map((c) =>
                h('option', { key: c.ip, value: c.ip }, c.label)),
            ]),
            h('input', {
              style: { ...S.input, width: 90 }, type: 'number', min: 1, max: 65535,
              value: port, onChange: (e) => setPort(e.target.value), 'aria-label': '端口',
            }),
            h('button', {
              style: S.btn, disabled: busy,
              onClick: async () => {
                await run('/config', { bindHost: selectedHost || null, port: Number(port) });
                flash('连接设置已保存');
              },
            }, '保存设置'),
            h('button', {
              style: S.btn, disabled: busy,
              onClick: async () => {
                await refresh();
                flash('已重新枚举本机网卡');
              },
            }, '刷新网卡'),
          ),
          status && status.config.bindHost && status.configHostValid === false
            ? h('div', { style: S.err },
                `保存的绑定 IP ${status.config.bindHost} 已不在当前网卡上（重启后动态 IP 可能变化）；请点「刷新网卡」后重新选择，再点「保存设置」或「启动」。`,
              )
            : null,
          h('div', { style: S.hint },
            '开启 Clash / 全局代理后会出现新的虚拟网卡（如 Mihomo、TUN），列表已标注网卡名与类型；选好后点「启动」或「保存设置」。服务运行中换 IP 请点「重启到新地址」。',
          ),
        ),

        // access URL
        h('div', { style: S.card },
          h('span', { style: S.label }, '访问地址（含本次 token，每次启动都会更新）'),
          status?.instance?.url
            ? h('div', null,
                h('div', { style: { ...S.mono, padding: '8px 10px', border: '1px solid var(--dsw-alias-border, rgba(128,128,128,0.3))', borderRadius: 6 } },
                  status.instance.url),
                h('div', { style: { ...S.row, marginTop: 10 } },
                  h('button', {
                    style: S.btnPrimary,
                    onClick: () => copyText(status.instance.url, flash),
                  }, '复制地址'),
                  h('button', {
                    style: S.btn,
                    onClick: () => { window.open(status.instance.url, '_blank', 'noopener'); },
                  }, '打开 WebUI'),
                ),
                h('div', { style: S.hint },
                  '宿主机浏览器用此地址打开一次后获得 30 天 cookie；相同 IP + 端口重启无需重复复制 token，换 IP 或端口需重新登录。',
                ),
              )
            : h('div', { style: S.hint }, running ? '正在从启动日志提取带 token 的地址，稍候点「刷新状态」…' : '尚未启动，启动后显示完整地址。'),
        ),

        // logs
        h('div', { style: S.card },
          h('div', { style: { ...S.row, justifyContent: 'space-between', marginBottom: 10 } },
            h('span', { style: S.label, marginBottom: 0 }, '日志'),
            h('div', { style: S.row },
              h('button', {
                style: { ...S.btn, opacity: tab === 'web' ? 1 : 0.6 },
                onClick: () => setTab('web'),
              }, 'WebUI 日志'),
              h('button', {
                style: { ...S.btn, opacity: tab === 'plugin' ? 1 : 0.6 },
                onClick: () => setTab('plugin'),
              }, '插件日志'),
              h('button', {
                style: S.btn, onClick: () => copyText(logs[tab] ?? '', flash),
              }, '复制全部'),
              h('button', {
                style: S.btn,
                onClick: async () => {
                  await api('/clear-logs', 'POST', { which: tab });
                  flash('日志已清空');
                  await loadLogs();
                },
              }, '清空'),
              h('button', { style: S.btn, onClick: loadLogs }, '刷新'),
            ),
          ),
          h('pre', { style: S.pre }, logs[tab] || '（暂无日志）'),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: 'dsh-web-fast', order: 60, label: () => 'Web 快速启动' },
          (props) => h(PanelIcon, { size: props?.size, active: props?.active }),
        ));
        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: 'dsh-web-fast' },
          () => h(Panel),
        ));
      },
    };
  },
});
