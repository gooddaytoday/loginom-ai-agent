// Tells the agent's own input in the Loginom window from a person's.
//
// Both reach the page as trusted events, so before each gesture the agent leaves a pass in every frame that names the
// event to come: the point of the pointer or the code of the key. What has no pass came from the person. A pass is open
// for as long as the page is busy with the gesture, up to a tenth of a second, so a pass that named nothing would let a
// person's click through. All of the agent's input goes through the browser library's raw mouse and keyboard; when a
// new version hides them, there is no guard, and the agent works as before.

const name = '__loginomAgentInput'
const patience = 1_000

function install({ name }) {
  if (globalThis[name]) return
  const guard = { passes: new Map(), until: 0, stop: undefined, target: undefined, pressed: '', foreign: false, clicked: true, lost: false, touched: 0 }
  Object.defineProperty(globalThis, name, { value: guard })
  const offset = side => {
    let value = 0
    try {
      for (let frame = window; frame !== top; frame = frame.parent) value += frame.frameElement.getBoundingClientRect()[side]
    } catch {}
    return value
  }
  const near = (event, x, y) =>
    Math.abs(event.clientX + offset('left') - x) < 1.5 && Math.abs(event.clientY + offset('top') - y) < 1.5
  const point = event => `${event.clientX},${event.clientY}`
  const fits = (pass, event) => {
    if (pass.click && !/click$/.test(event.type)) return false
    if (event instanceof MouseEvent) return pass.x !== undefined && near(event, pass.x, pass.y)
      // A native drag starts where the button went down, not where the pointer is by then.
      || event.type === 'dragstart' && guard.pressed === point(event)
    if (event instanceof KeyboardEvent) return pass.code !== undefined && (event.code === pass.code || event.type === 'keypress')
    return pass.x === undefined
  }
  // The agent's own event. Returns false for a click the browser gave to a common parent, because the person pressed
  // the button inside the agent's click: the page must not see it, the gesture is repeated.
  const own = (event, pass) => {
    if (event.type === 'mousedown') Object.assign(guard, { target: event.target, pressed: point(event), foreign: false, clicked: false })
    if (event.type === 'mouseup') {
      guard.lost = guard.foreign && guard.pressed === point(event)
      guard.pressed = ''
    }
    if (event.type !== 'click') return true
    if (guard.lost && !pass.click && event.target !== guard.target) return false
    guard.clicked = true
    return true
  }
  const types = ['pointerdown', 'pointerup', 'pointermove', 'pointerrawupdate', 'pointerover', 'pointerout', 'pointerenter',
    'pointerleave', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'click',
    'auxclick', 'dblclick', 'contextmenu', 'wheel', 'touchstart', 'touchmove', 'touchend', 'keydown', 'keypress', 'keyup',
    'beforeinput', 'copy', 'cut', 'paste', 'dragstart', 'dragenter', 'dragover', 'drop']
  for (const type of types) addEventListener(type, event => {
    if (!event.isTrusted) return
    const pass = [...guard.passes.values()].find(pass => fits(pass, event))
    const mine = pass !== undefined && own(event, pass)
    if (mine) return
    if (!pass && /^(?:pointer|mouse)(?:down|up)$/.test(type)) guard.foreign = true
    const stop = !pass && globalThis === top && event instanceof MouseEvent && guard.stop?.(event)
    // The clock decides here, not a timer: a covered window runs its timers late.
    if (!pass && !stop && Date.now() >= guard.until) {
      if (/^(?:pointerdown|mousedown|keydown|beforeinput|paste|drop)$/.test(type)) {
        guard.touched = Date.now()
        // A frame can be gone by the time somebody asks.
        try { top[name].touched = guard.touched } catch {}
      }
      return
    }
    // A cancelled pointer event would take the agent's next mouse events away with it: it is only hidden.
    if (!type.startsWith('pointer')) event.preventDefault()
    event.stopImmediatePropagation()
    if (stop && type === 'click') stop()
  }, { capture: true, passive: false })
}

/** Marks the agent's input on `page`. Undefined when the library's raw input is out of reach. */
export async function createWindowGuard(page) {
  const target = page._connection?.toImpl?.(page)
  const mouse = target?.mouse?._raw, keyboard = target?.keyboard?._raw
  const gestures = [[mouse, ['move', 'down', 'up', 'wheel']], [keyboard, ['keydown', 'keyup', 'sendText']]]
  if (gestures.some(([raw, methods]) => methods.some(method => typeof raw?.[method] !== 'function'))) return

  const drift = () => Date.now() - performance.now()
  const state = { active: false, until: 0, sequence: 0, pressed: undefined, unmarked: 0, drift: drift() }
  // A native dialog holds the page: the agent's gesture then goes on without its pass.
  const everyFrame = async (action, input) => {
    let timer
    const waited = new Promise(resolve => { timer = setTimeout(resolve, patience, []) })
    try {
      return await Promise.race([waited, Promise.all(page.frames().map(frame => frame.evaluate(action, input).catch(() => undefined)))])
    } finally { clearTimeout(timer) }
  }
  const open = (id, pass) => everyFrame(({ name, id, pass }) => { globalThis[name]?.passes.set(id, pass) }, { name, id, pass })
  const close = id => everyFrame(({ name, id }) => { globalThis[name]?.passes.delete(id) }, { name, id })
  const stolen = async () => (await everyFrame(({ name }) => {
    const guard = globalThis[name], stolen = guard?.lost === true && !guard.clicked
    if (guard) guard.lost = false
    return stolen
  }, { name })).includes(true)

  const press = mouse.down.bind(mouse)
  for (const [raw, methods] of gestures) for (const method of methods) {
    const act = raw[method].bind(raw)
    // Raw methods take the progress first: (progress, x, y, …), (progress, modifiers, key, description, …) and (progress, text).
    raw[method] = async (...input) => {
      const down = state.pressed
      if (method === 'down') state.pressed = input
      if (method === 'up') state.pressed = undefined
      if (!state.active) {
        state.unmarked = Date.now()
        return act(...input)
      }
      const id = ++state.sequence
      const pass = raw === mouse ? { x: input[1], y: input[2] } : { code: method === 'sendText' ? undefined : input[3]?.code }
      try {
        await open(id, pass)
        const result = await act(...input)
        if (method === 'up' && down && await stolen()) {
          await open(id, { ...pass, click: true })
          // The agent's own gesture has already succeeded: a page that is gone by now is not its failure.
          await Promise.all([press(...down), act(...input)]).catch(() => undefined)
        }
        return result
      } finally { await close(id) }
    }
  }

  const apply = frame => frame.evaluate(({ name, until }) => {
    const guard = globalThis[name]
    if (guard) guard.until = until
  }, { name, until: state.until }).catch(() => undefined)
  await page.addInitScript(install, { name })
  for (const frame of page.frames()) await frame.evaluate(install, { name }).catch(() => undefined)
  page.on('framenavigated', frame => { if (state.until > Date.now()) void apply(frame) })
  return {
    /** Whether a person's click or key reached the page since then. True as well when that cannot be told. */
    async touchedSince(time) {
      // Once the clock has stepped back, a later touch can carry an earlier time.
      if (state.unmarked >= time || drift() < state.drift - 100) return true
      state.drift = drift()
      const seen = await everyFrame(({ name }) => globalThis[name]?.touched ?? null, { name })
      return !seen.length || seen.some(at => typeof at !== 'number' || at >= time)
    },
    /** `active`: the agent works in the window, so its input is told apart. `until`: the person's input is stopped until then. */
    update({ active, until = 0 }) {
      state.active = active
      state.until = until
      for (const frame of page.frames()) void apply(frame)
    },
  }
}
