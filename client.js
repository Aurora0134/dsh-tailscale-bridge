window.__ModuleLoader__.load({
  id: 'dsh-tailscale-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-tailscale-bridge'
    const ENDPOINT = '/api/tailscale-bridge'

    const dictionaries = {
      zh: {
        title: '远程访问',
        summary: '在私有网络中通过手机或其他设备打开当前工作区。',
        toggle: '允许远程访问',
        'toggle.description': '开启后，同一私有网络中的设备可用下方地址打开当前工作区。',
        loading: '正在读取连接状态…',
        unreachable: '无法读取连接状态。',
        retry: '重试',
        noCli: '未检测到 Tailscale',
        'noCli.description': '安装并登录 Tailscale 后重试。',
        offline: '私有网络未连接',
        'offline.description': '在 Tailscale 中登录此设备后重试。',
        undeclared: '当前域名未被宿主接受',
        'undeclared.description': '需要在宿主配置中允许下方域名，重启后生效。',
        idle: '当前未对外开放。',
        stale: '发布状态与当前服务不一致',
        'stale.description': '关闭后重新开启即可恢复。',
        address: '访问地址',
        'address.description': '在已加入同一私有网络的设备上打开此地址。',
        qr: '扫码打开',
        actionFailed: '操作未完成，请重试。',
      },
      en: {
        title: 'Remote access',
        summary: 'Open this workspace from a phone or another device on your private network.',
        toggle: 'Allow remote access',
        'toggle.description': 'When on, devices on the same private network can open this workspace at the address below.',
        loading: 'Reading connection status…',
        unreachable: 'Connection status is unavailable.',
        retry: 'Retry',
        noCli: 'Tailscale not found',
        'noCli.description': 'Install and sign in to Tailscale, then retry.',
        offline: 'Private network offline',
        'offline.description': 'Sign this device in to Tailscale, then retry.',
        undeclared: 'This domain is not accepted by the host',
        'undeclared.description': 'Allow the domain below in the host configuration; it takes effect after a restart.',
        idle: 'Not published.',
        stale: 'The published address does not match the current service',
        'stale.description': 'Turn it off and on again to restore.',
        address: 'Address',
        'address.description': 'Open this address on a device joined to the same private network.',
        qr: 'Scan to open',
        actionFailed: 'The change did not complete. Try again.',
      },
    }

    const styles = `
      .dsh-tailscale-bridge-panel {
        display: flex;
        flex-direction: column;
        gap: 12px;
        color: var(--dsw-alias-label-primary);
      }
      .dsh-tailscale-bridge-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        min-height: 44px;
        padding: 8px 12px;
        box-sizing: border-box;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dsh-tailscale-bridge-copy {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .dsh-tailscale-bridge-label {
        font-size: 14px;
        line-height: 20px;
        font-weight: 500;
      }
      .dsh-tailscale-bridge-description {
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-tailscale-bridge-switch {
        flex: 0 0 34px;
        width: 34px;
        height: 20px;
        border: 0;
        padding: 2px;
        border-radius: 10px;
        background: var(--dsw-alias-state-idle-primary);
        cursor: pointer;
      }
      .dsh-tailscale-bridge-switch[aria-checked='true'] {
        background: var(--dsw-alias-brand-primary);
      }
      .dsh-tailscale-bridge-switch:disabled { opacity: .55; cursor: default; }
      .dsh-tailscale-bridge-switch:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 2px;
      }
      .dsh-tailscale-bridge-knob {
        display: block;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--dsw-alias-bg-base);
      }
      .dsh-tailscale-bridge-switch[aria-checked='true'] .dsh-tailscale-bridge-knob {
        transform: translateX(14px);
      }
      .dsh-tailscale-bridge-notice {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-tailscale-bridge-notice[data-tone='error'] {
        color: var(--dsw-alias-state-error-primary);
      }
      .dsh-tailscale-bridge-domain {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        word-break: break-all;
      }
      .dsh-tailscale-bridge-address {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dsh-tailscale-bridge-url {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        line-height: 18px;
        word-break: break-all;
        user-select: all;
      }
      .dsh-tailscale-bridge-qr {
        align-self: flex-start;
        border-radius: 6px;
        background: #ffffff;
      }
      .dsh-tailscale-bridge-inline {
        align-self: flex-start;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 6px;
        padding: 4px 10px;
        font-size: 12px;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-base);
        cursor: pointer;
      }
    `

    async function request(method, body) {
      const response = await fetch(ENDPOINT, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!response.ok) throw new Error('status ' + response.status)
      return await response.json()
    }

    /**
     * Reduce the host status to the one condition the page reports.
     * @param {object} state - page state.
     * @returns {string} the condition name.
     */
    function diagnose(state) {
      if (state.status === 'loading') return 'loading'
      if (state.status === 'failed') return 'unreachable'
      const data = state.data
      if (data === undefined || data.cli !== true) return 'no-cli'
      const tailnet = data.tailnet ?? {}
      if (tailnet.state !== 'Running' || typeof tailnet.domain !== 'string') return 'offline'
      const fence = data.fence ?? {}
      if (fence.declared !== true || fence.state === 'declared') return 'undeclared'
      const serve = data.serve ?? {}
      if (serve.published === true && serve.matches === true) return 'published'
      if (serve.published === true) return 'stale'
      return 'idle'
    }

    function BridgePanel(props) {
      const { t, view } = props
      const [state, setState] = React.useState({ status: 'loading' })
      const [busy, setBusy] = React.useState(false)
      const [failed, setFailed] = React.useState(false)
      const alive = React.useRef(true)

      const load = React.useCallback(async () => {
        try {
          const data = await request('GET')
          if (alive.current) setState({ status: 'ready', data })
        } catch {
          if (alive.current) setState({ status: 'failed' })
        }
      }, [])

      React.useEffect(() => {
        alive.current = true
        void load()
        return () => { alive.current = false }
      }, [load])

      const toggle = async (next) => {
        if (busy) return
        setBusy(true)
        setFailed(false)
        try {
          const data = await request('POST', { action: next ? 'publish' : 'withdraw' })
          setState({ status: 'ready', data })
          setFailed(data.failure !== undefined)
        } catch {
          setFailed(true)
        } finally {
          setBusy(false)
        }
      }

      if (view === 'summary') return t('summary')

      const condition = diagnose(state)
      const data = state.status === 'ready' ? state.data : undefined
      const checked = condition === 'published' || condition === 'stale'
      const actionable = condition === 'idle' || condition === 'published' || condition === 'stale'
      const domain = data?.tailnet?.domain
      const url = data?.url
      const qr = data?.qr

      const notice = (() => {
        if (condition === 'loading') return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' }, t('loading'))
        if (condition === 'unreachable') {
          return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' },
            t('unreachable') + ' ',
            h('button', { className: 'dsh-tailscale-bridge-inline', type: 'button', onClick: () => { void load() } }, t('retry')))
        }
        if (condition === 'no-cli') {
          return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' },
            t('noCli') + ' — ' + t('noCli.description'))
        }
        if (condition === 'offline') {
          return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' },
            t('offline') + ' — ' + t('offline.description'))
        }
        if (condition === 'undeclared') {
          return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' },
            t('undeclared') + ' — ' + t('undeclared.description'),
            domain === undefined ? null : h('br'),
            domain === undefined ? null : h('code', { className: 'dsh-tailscale-bridge-domain' }, domain))
        }
        if (condition === 'stale') {
          return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' },
            t('stale') + ' — ' + t('stale.description'))
        }
        if (condition === 'idle') {
          return h('p', { className: 'dsh-tailscale-bridge-notice', role: 'status' }, t('idle'))
        }
        return null
      })()

      const address = checked && url !== undefined
        ? h('div', { className: 'dsh-tailscale-bridge-address' },
            h('span', { className: 'dsh-tailscale-bridge-label' }, t('address')),
            h('span', { className: 'dsh-tailscale-bridge-description' }, t('address.description')),
            h('code', { className: 'dsh-tailscale-bridge-url' }, url),
            qr === undefined ? null : h('svg', {
              className: 'dsh-tailscale-bridge-qr',
              viewBox: '-4 -4 ' + String(qr.size + 8) + ' ' + String(qr.size + 8),
              width: 176,
              height: 176,
              role: 'img',
              'aria-label': t('qr'),
              shapeRendering: 'crispEdges',
            },
              h('rect', { x: -4, y: -4, width: qr.size + 8, height: qr.size + 8, fill: '#ffffff' }),
              h('path', { d: qr.path, fill: '#000000' })))
        : null

      return h(React.Fragment, null,
        h('style', null, styles),
        h('div', { className: 'dsh-tailscale-bridge-panel', 'aria-busy': busy },
          h('div', { className: 'dsh-tailscale-bridge-row' },
            h('div', { className: 'dsh-tailscale-bridge-copy' },
              h('span', { className: 'dsh-tailscale-bridge-label', id: 'dsh-tailscale-bridge-toggle' }, t('toggle')),
              h('span', { className: 'dsh-tailscale-bridge-description', id: 'dsh-tailscale-bridge-toggle-description' }, t('toggle.description'))),
            h('button', {
              className: 'dsh-tailscale-bridge-switch',
              type: 'button',
              role: 'switch',
              'aria-checked': checked,
              'aria-labelledby': 'dsh-tailscale-bridge-toggle',
              'aria-describedby': 'dsh-tailscale-bridge-toggle-description',
              disabled: busy || !actionable,
              onClick: () => { void toggle(!checked) },
            }, h('span', { className: 'dsh-tailscale-bridge-knob', 'aria-hidden': true }))),
          notice,
          failed ? h('p', { className: 'dsh-tailscale-bridge-notice', role: 'alert', 'data-tone': 'error' }, t('actionFailed')) : null,
          address))
    }

    return {
      inject: ['slots', 'locale'],
      diagnose,
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-tailscale-bridge: translations')
        ctx.slots.inject('plugins.item', () => ctx.slots.register({
          name: 'plugins.item',
          id: 'tailscale-bridge',
          order: 30,
          label: () => t('title'),
          locale: NS,
        }, BridgePanel))
      },
    }
  },
})
