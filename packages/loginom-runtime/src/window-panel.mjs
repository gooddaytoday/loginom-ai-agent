// The panel in the conversation's Loginom window: what the agent does there, for a person who looks at the window and
// not at the chat. The server counts its words (`loginom-agent/src/window-panel.ts`); this module only shows them.
//
// The agent counts every change of the document (`client/lib/workspace-ui.mjs`) and refuses a step when it moved. So the
// panel's element is added once when the page loads and never touched again: everything that changes is inside its closed
// shadow tree, which that counter does not see. While the agent works nothing in it takes part in hit testing.

const name = '__loginomAgentPanel'
// The server repeats the message every five seconds while the turn runs. Silence means that the agent is gone.
const silence = 20_000
const farewell = 8_000

function mount({ origin, name, silence, farewell }) {
  if (globalThis !== top || location.origin !== origin || globalThis[name]) return
  const state = { panel: undefined, until: 0, hidden: false }
  const host = document.createElement('div')
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none'
  const root = host.attachShadow({ mode: 'closed' })
  const make = (tag, className, parent) => {
    const element = document.createElement(tag)
    element.className = className
    parent.append(element)
    return element
  }
  const style = document.createElement('style')
  style.textContent = `
    .card{position:fixed;right:12px;bottom:12px;box-sizing:border-box;width:min(340px,calc(100vw - 24px));padding:12px 14px;border:1px solid #434957;border-radius:10px;background:#262a34;color:#f1f3f7;box-shadow:0 8px 28px #0006;font:14px/1.4 system-ui,"Segoe UI",sans-serif;pointer-events:none}
    .card[hidden],.card [hidden]{display:none}
    .head{display:flex;gap:12px;align-items:center;justify-content:space-between}
    .title{font-weight:600;overflow-wrap:anywhere}
    .calm .title{font-weight:400}
    .time{flex:none;color:#a7aebc;font-variant-numeric:tabular-nums}
    .list{margin:8px 0 0;padding:0;list-style:none}
    .row{display:grid;grid-template-columns:18px minmax(0,1fr);gap:6px;padding:2px 0;color:#a7aebc}
    .row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .row i{font-style:normal;text-align:center}
    .now{color:#f1f3f7;font-weight:600}
    .now i{width:8px;height:8px;margin:6px 5px;border-radius:50%;background:#6fb1f2;animation:pulse 1.4s infinite}
    @keyframes pulse{50%{opacity:.3}}
    @media (prefers-reduced-motion:reduce){.now i{animation:none}}
    .foot{display:flex;justify-content:flex-end;margin-top:10px}
    button{flex:none;min-height:32px;padding:4px 14px;border:1px solid #6fb1f2;border-radius:7px;background:#6fb1f2;color:#14181f;font:600 14px system-ui,"Segoe UI",sans-serif;cursor:pointer}
    button:focus-visible{outline:2px solid #f1f3f7;outline-offset:2px}
  `
  root.append(style)
  const card = make('section', 'card', root)
  card.setAttribute('role', 'status')
  card.hidden = true
  const head = make('div', 'head', card)
  const title = make('span', 'title', head)
  const time = make('span', 'time', head)
  const chat = make('button', 'chat', head)
  chat.type = 'button'
  const list = make('ul', 'list', card)

  const working = () => state.panel?.state === 'work' || state.panel?.state === 'stopping'
  const row = (mark, text, now) => {
    const item = make('li', now ? 'row now' : 'row', list)
    make('i', '', item).textContent = mark
    // Names of files and nodes are the person's text, never markup.
    make('span', '', item).textContent = text
  }
  const draw = () => {
    const panel = state.panel
    card.hidden = !panel || state.hidden
    if (!panel) return
    const busy = working()
    card.classList.toggle('calm', !busy)
    card.style.pointerEvents = busy ? 'none' : 'auto'
    title.textContent = panel.title
    time.textContent = panel.time ?? ''
    time.hidden = !busy
    chat.textContent = panel.button ?? ''
    chat.hidden = busy || !panel.button
    list.replaceChildren()
    list.hidden = !busy
    if (!busy) return
    for (const text of panel.done) row('✓', text)
    if (panel.now) row('', panel.now, true)
  }
  const clear = () => {
    state.panel = undefined
    draw()
  }
  chat.addEventListener('click', event => {
    if (!event.isTrusted) return
    void globalThis[name + 'Action']?.('chat')
    if (state.panel?.state !== 'ask') clear()
  })
  // A finished turn leaves the window with the person's next click anywhere in it. A question stays until its answer.
  addEventListener('pointerdown', event => {
    if (event.isTrusted && state.panel && !working() && state.panel.state !== 'ask' && event.target !== host) clear()
  }, true)
  // Timers of a covered window run late, so each check compares the clock.
  setInterval(() => {
    if (state.panel && state.until && Date.now() > state.until) clear()
  }, 1_000)

  const add = () => document.documentElement.append(host)
  if (document.documentElement) add()
  else addEventListener('DOMContentLoaded', add, { once: true })

  Object.defineProperty(globalThis, name, {
    value: Object.freeze({
      show(panel) {
        state.panel = panel.state === 'none' ? undefined : panel
        state.until = working() ? Date.now() + silence
          : ['done', 'stopped'].includes(panel.state) ? Date.now() + farewell : 0
        draw()
      },
      hide(hidden) {
        state.hidden = hidden
        draw()
      },
    }),
  })
}

export async function createWindowPanel(page, { origin, onAction }) {
  const state = { panel: undefined, at: 0 }
  const show = () => {
    const panel = state.panel
    if (!panel) return
    // A page that loaded again shows what still holds.
    if (['done', 'stopped', 'fail'].includes(panel.state) && Date.now() - state.at > farewell) return
    void page.evaluate(({ name, panel }) => globalThis[name]?.show(panel), { name, panel }).catch(() => undefined)
  }
  await page.exposeBinding(name + 'Action', ({ frame }, action) => {
    if (action === 'chat' && frame === page.mainFrame() && new URL(frame.url()).origin === origin) onAction(action)
  })
  const input = { origin, name, silence, farewell }
  await page.addInitScript(mount, input)
  await page.evaluate(mount, input)
  page.on('domcontentloaded', show)
  // The model looks at Loginom, not at the panel. Both kinds of its screenshots go through the page's screenshotter.
  const hide = hidden => Promise.race([
    page.evaluate(({ name, hidden }) => globalThis[name]?.hide(hidden), { name, hidden }).catch(() => undefined),
    // A native dialog holds the page: the screenshot itself decides what happens then.
    new Promise(resolve => setTimeout(resolve, 1_000).unref()),
  ])
  const camera = page._connection?.toImpl?.(page)?.screenshotter
  for (const method of ['screenshotPage', 'screenshotElement']) {
    if (typeof camera?.[method] !== 'function') continue
    const shoot = camera[method].bind(camera)
    camera[method] = async (...input) => {
      await hide(true)
      try { return await shoot(...input) } finally { await hide(false) }
    }
  }
  return {
    update(panel) {
      state.panel = panel
      state.at = Date.now()
      show()
    },
  }
}
