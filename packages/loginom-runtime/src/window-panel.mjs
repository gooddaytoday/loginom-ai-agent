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

function mount({ origin, name, guardName, silence }) {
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
    .head{display:flex;flex-wrap:wrap;gap:0 12px;align-items:center;justify-content:space-between}
    .title{font-weight:600;overflow-wrap:anywhere}
    .ask .head{flex-wrap:nowrap}
    .ask .title{font-weight:400}
    .ended .head{padding-right:28px;justify-content:flex-start}
    .time,.note{color:#a7aebc;font-variant-numeric:tabular-nums}
    .note{margin:8px 0 0}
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
    .close{position:absolute;top:6px;right:6px;width:32px;min-height:32px;padding:0;border:0;background:none;color:#a7aebc;font-size:20px;line-height:1}
    .close:hover{color:#f1f3f7}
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
  const list = make('ul', 'list', card)
  const note = make('p', 'note', card)
  const foot = make('div', 'foot', card)
  const button = (className, parent) => {
    const element = make('button', className, parent)
    element.type = 'button'
    return element
  }
  const stop = button('stop', foot)
  stop.tabIndex = -1
  const chat = button('chat', foot)
  const close = button('close', card)
  close.textContent = '×'

  const working = () => state.panel?.state === 'work' || state.panel?.state === 'stopping'
  const ended = () => ['done', 'stopped', 'fail'].includes(state.panel?.state)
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
    card.classList.toggle('ended', ended())
    card.classList.toggle('ask', panel.state === 'ask')
    card.style.pointerEvents = busy ? 'none' : 'auto'
    title.textContent = panel.title
    time.textContent = panel.time ?? ''
    time.hidden = !panel.time
    note.textContent = panel.note ?? ''
    note.hidden = !panel.note
    chat.textContent = panel.button ?? ''
    chat.hidden = busy || !panel.button
    // A question is one line with its button; what has ended is a short account with the button below it.
    if (chat.parentNode !== (panel.state === 'ask' ? head : foot)) (panel.state === 'ask' ? head : foot).append(chat)
    close.hidden = !ended()
    close.setAttribute('aria-label', panel.close ?? '')
    stop.hidden = !busy || !panel.stoppable
    foot.hidden = stop.hidden && (chat.hidden || panel.state === 'ask')
    stop.textContent = panel.button ?? ''
    stop.disabled = panel.state === 'stopping' || state.asked
    list.replaceChildren()
    list.hidden = !panel.done.length && !panel.now
    for (const text of panel.done) row(text)
    if (panel.now) row(panel.now, true)
  }
  const clear = () => {
    state.panel = undefined
    draw()
  }
  // What has ended stays until the person closes it, opens the chat or asks for something new: they may have been away.
  // A question stays until its answer.
  const act = action => event => {
    if (!event.isTrusted) return
    void globalThis[name + 'Action']?.(action)
    if (ended()) clear()
  }
  chat.addEventListener('click', act('chat'))
  close.addEventListener('click', act('close'))
  // The agent clicks through this button as through the rest of the panel, so the button itself hears nobody. The guard
  // knows a person's click from the agent's and asks whether it fell here.
  const guard = globalThis[guardName]
  if (guard) guard.stop = event => {
    const box = stop.getBoundingClientRect()
    if (card.hidden || stop.hidden || event.clientX < box.left || event.clientX > box.right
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
        state.until = working() ? Date.now() + silence : 0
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
    const guarded = guard !== undefined
    void page.evaluate(({ name, panel }) => globalThis[name]?.show(panel), {
      name, panel: { ...panel, stoppable: guarded, locked: guarded },
    }).catch(() => undefined)
  }
  await page.exposeBinding(name + 'Action', ({ frame }, action) => {
    if (!['chat', 'stop', 'close'].includes(action) || frame !== page.mainFrame() || new URL(frame.url()).origin !== origin) return
    // A page that loads again does not bring back what the person has closed.
    if (action !== 'stop' && state.panel?.state !== 'ask') state.panel = undefined
    if (action !== 'close') onAction(action)
  })
  const input = { origin, name, guardName, silence }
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
