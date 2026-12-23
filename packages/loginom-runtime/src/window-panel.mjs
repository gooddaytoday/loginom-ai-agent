// The panel in the conversation's Loginom window: what the agent does there, for a person who looks at the window and
// not at the chat. The server counts its words (`loginom-agent/src/window-panel.ts`); this module only shows them.
//
// The agent counts every change of the document (`client/lib/workspace-ui.mjs`) and refuses a step when it moved. So the
// panel's element is added once when the page loads and never touched again: everything that changes is inside its closed
// shadow tree, which that counter does not see. While the agent works nothing in it takes part in hit testing.

const name = '__loginomAgentPanel'
const guardName = '__loginomAgentInput'
// The server repeats the message every five seconds while the turn runs. Silence means that the agent is gone.
const silence = 20_000
const farewell = 8_000

function mount({ origin, name, guardName, silence, farewell }) {
  if (globalThis !== top || location.origin !== origin || globalThis[name]) return
  const state = { panel: undefined, until: 0, hidden: false, asked: false }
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
    .dim{position:fixed;inset:0;background:#141a26;opacity:.25;pointer-events:none}
    .card{position:fixed;right:12px;bottom:12px;box-sizing:border-box;width:min(340px,calc(100vw - 24px));padding:12px 14px;border:1px solid #434957;border-radius:10px;background:#262a34;color:#f1f3f7;box-shadow:0 8px 28px #0006;font:14px/1.4 system-ui,"Segoe UI",sans-serif;pointer-events:none}
    [hidden]{display:none!important}
    .head{display:flex;gap:12px;align-items:center;justify-content:space-between}
    .title{font-weight:600;overflow-wrap:anywhere}
    .calm .title{font-weight:400}
    .time{flex:none;color:#a7aebc;font-variant-numeric:tabular-nums}
    .list{margin:8px 0 0;padding:0;list-style:none}
    .row{display:grid;grid-template-columns:18px minmax(0,1fr);gap:6px;padding:2px 0;color:#a7aebc}
    .row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .row i{width:5px;height:9px;margin:3px 0 0 6px;border:solid #a7aebc;border-width:0 2px 2px 0;transform:rotate(42deg)}
    .now{color:#f1f3f7;font-weight:600}
    .now i{width:8px;height:8px;margin:6px 5px;border:0;border-radius:50%;background:#6fb1f2;transform:none;animation:pulse 1.4s infinite}
    @keyframes pulse{50%{opacity:.3}}
    @media (prefers-reduced-motion:reduce){.now i{animation:none}}
    .foot{display:flex;justify-content:flex-end;margin-top:10px}
    button{flex:none;min-height:32px;padding:4px 14px;border:1px solid #6fb1f2;border-radius:7px;background:#6fb1f2;color:#14181f;font:600 14px system-ui,"Segoe UI",sans-serif;cursor:pointer}
    .stop{border-color:#434957;background:none;color:#f1f3f7}
    .stop:disabled{opacity:.5}
    button:focus-visible{outline:2px solid #f1f3f7;outline-offset:2px}
  `
  root.append(style)
  const dim = make('div', 'dim', root)
  dim.hidden = true
  const card = make('section', 'card', root)
  card.setAttribute('role', 'status')
  card.hidden = true
  const head = make('div', 'head', card)
  const title = make('span', 'title', head)
  const time = make('span', 'time', head)
  const chat = make('button', 'chat', head)
  chat.type = 'button'
  const list = make('ul', 'list', card)
  const foot = make('div', 'foot', card)
  const stop = make('button', 'stop', foot)
  stop.type = 'button'
  stop.tabIndex = -1

  const working = () => state.panel?.state === 'work' || state.panel?.state === 'stopping'
  const row = (text, now) => {
    const item = make('li', now ? 'row now' : 'row', list)
    make('i', '', item)
    // Names of files and nodes are the person's text, never markup.
    make('span', '', item).textContent = text
  }
  const draw = () => {
    const panel = state.panel
    card.hidden = !panel || state.hidden
    const busy = working()
    // Dark: the agent works. Light: the person's turn.
    dim.hidden = card.hidden || !busy || !panel.locked
    if (!panel) return
    card.classList.toggle('calm', !busy)
    card.style.pointerEvents = busy ? 'none' : 'auto'
    title.textContent = panel.title
    time.textContent = panel.time ?? ''
    time.hidden = !busy
    chat.textContent = panel.button ?? ''
    chat.hidden = busy || !panel.button
    foot.hidden = !busy || !panel.stoppable
    stop.textContent = panel.button ?? ''
    stop.disabled = panel.state === 'stopping' || state.asked
    list.replaceChildren()
    list.hidden = !busy
    if (!busy) return
    for (const text of panel.done) row(text)
    if (panel.now) row(panel.now, true)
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
  // The agent clicks through this button as through the rest of the panel, so the button itself hears nobody. The guard
  // knows a person's click from the agent's and asks whether it fell here.
  const guard = globalThis[guardName]
  if (guard) guard.stop = event => {
    const box = stop.getBoundingClientRect()
    if (card.hidden || foot.hidden || event.clientX < box.left || event.clientX > box.right
      || event.clientY < box.top || event.clientY > box.bottom) return
    return () => {
      if (stop.disabled) return
      state.asked = true
      draw()
      void globalThis[name + 'Action']?.('stop')
    }
  }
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
        if (panel.state !== 'work') state.asked = false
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

/** `guard` tells a person's input from the agent's; without it the panel only shows what happens. */
export async function createWindowPanel(page, { origin, onAction, guard }) {
  const state = { panel: undefined, at: 0 }
  const show = () => {
    const panel = state.panel
    if (!panel) return
    // A page that loaded again shows what still holds.
    if (['done', 'stopped', 'fail'].includes(panel.state) && Date.now() - state.at > farewell) return
    const guarded = guard !== undefined
    void page.evaluate(({ name, panel }) => globalThis[name]?.show(panel), {
      name, panel: { ...panel, stoppable: guarded, locked: guarded },
    }).catch(() => undefined)
  }
  await page.exposeBinding(name + 'Action', ({ frame }, action) => {
    if ((action === 'chat' || action === 'stop') && frame === page.mainFrame() && new URL(frame.url()).origin === origin) onAction(action)
  })
  const input = { origin, name, guardName, silence, farewell }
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
      const active = panel.state === 'work' || panel.state === 'stopping'
      guard?.update({ active, until: active ? state.at + silence : 0 })
      show()
    },
  }
}
