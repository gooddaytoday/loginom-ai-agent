const root = document.documentElement
const toggle = document.querySelector(".toggle")
const chat = document.querySelector(".chat")
const divider = document.querySelector(".divider")
const live = document.querySelector(".live")
const screen = document.querySelector(".screen")

// --- Чат поверх окна ---

// Окно Loginom всегда во всю страницу, чат лежит на нём. Ширина окна от чата не зависит: агент работает в этом же окне, и
// в узком часть столбцов уходила за край. Пока агент не открыл окно, чат занимает всю страницу
// (data-window).
function showChat(open) {
  localStorage["studio.open"] = root.dataset.chat = open ? "open" : "closed"
  toggle.ariaExpanded = open
}

toggle.addEventListener("click", () => showChat(root.dataset.chat === "closed"))

// «Открыть чат» в плашке окна Loginom, ссылки из самого Loginom (новые вкладки там закрываются, адрес приходит сюда) и
// файлы: скачанные в окне и выгруженные агентом.
new EventSource("/api/event").addEventListener("message", (event) => {
  const { type, data, location } = JSON.parse(event.data)
  if (type === "rpc.loginom.windows.openChat") showChat(true)
  if (type === "rpc.loginom.windows.openLink") open(data.url, "_blank", "noopener")
  if (type === "rpc.loginom.windows.saveFile") saveFile(data.path, location.directory)
})

function saveFile(path, directory) {
  const link = document.createElement("a")
  const query = new URLSearchParams({ "location[directory]": directory })
  link.href = `/api/fs/read/${path.split("/").map(encodeURIComponent).join("/")}?${query}`
  link.download = ""
  link.click()
}

function setChatWidth(width) {
  chat.style.setProperty("--width", `${Math.round(width)}px`)
  // CSS ограничивает ширину, поэтому сохраняется то, что получилось на экране.
  localStorage["studio.width"] = chat.offsetWidth
}

divider.addEventListener("pointerdown", (event) => {
  divider.setPointerCapture(event.pointerId)
  root.classList.add("dragging")
})
divider.addEventListener("pointermove", (event) => {
  if (root.classList.contains("dragging")) setChatWidth(event.clientX - chat.offsetLeft)
})
divider.addEventListener("lostpointercapture", () => root.classList.remove("dragging"))
divider.addEventListener("keydown", (event) => {
  const step = { ArrowLeft: -24, ArrowRight: 24 }[event.key]
  if (step) setChatWidth(chat.offsetWidth + step)
})

// --- Место ---

// Портал закрывает место, где долго никто не работает. Сам чат ходит на сервер и без человека, поэтому о работе говорят
// только щелчки и клавиши, здесь и в рамке чата.
let worked = 0
function work() {
  if (Date.now() - worked < 60_000) return
  worked = Date.now()
  void fetch("/account/ping", { method: "POST" }).catch(() => {})
}
const frame = chat.querySelector("iframe")
function listen(target) {
  for (const type of ["pointerdown", "keydown", "wheel"]) target.addEventListener(type, work, { capture: true, passive: true })
}
listen(window)
frame.addEventListener("load", () => listen(frame.contentWindow))

// Место закрылось или сеанс кончился: чат показал бы ошибку, а окно — «нет связи».
setInterval(async () => {
  const response = await fetch("/account/alive").catch(() => undefined)
  const state = response?.ok ? (await response.json()).state : undefined
  if (state === "out") location.replace("/account/login")
  if (state === "paused") location.replace("/account/paused")
}, 20_000)

// --- Живое окно ---

const notices = {
  connecting: ["Подключение", "Подключаемся к окну Loginom", "Обычно это занимает несколько секунд."],
  // Закрытое окно и свёрнутое отсюда не различить, поэтому текст верен для обоих.
  empty: [
    "Окно не открыто",
    "Окна Loginom сейчас не видно",
    "Агент откроет его, когда начнёт работу. Если окно было открыто и свернулось, щёлкните здесь, и оно вернётся.",
  ],
  connected: ["Окно открыто", "", ""],
  lost: ["Нет связи с окном", "Нет связи с окном Loginom", "Подключаемся снова, ничего нажимать не нужно."],
}

let RFB
let rfb
let attempts = 0

function setState(state) {
  if (root.dataset.state === state) return
  root.dataset.state = state
  // Обратно не меняется: свёрнутое окно возвращают щелчком по сообщению, и оно должно остаться на виду.
  if (state === "connected") root.dataset.window = "open"
  const [status, title, text] = notices[state]
  document.querySelector(".status").textContent = status
  document.querySelector(".notice h1").textContent = title
  document.querySelector(".notice p").textContent = text
}

// Экран в контейнере принимает размер страницы, но не меньше 1280×720: продукт рассчитан на окно Loginom не уже 1280. В
// более узком часть столбцов в настройках узлов уходит за край, и агент до них не дотягивается. На странице поменьше экран
// больше её в тех же пропорциях, а картинка уменьшается здесь. Вкладки и адресная строка Chromium, верхние 87 точек
// экрана, уходят за верхний край.
const strip = 87
let scale = 1
new ResizeObserver(() => {
  scale = Math.min(1, live.clientWidth / 1280, live.clientHeight / (720 - strip))
  screen.style.top = `${-strip * scale}px`
}).observe(live)

function requestedSize() {
  return { w: Math.round(screen.clientWidth / scale), h: Math.round(screen.clientHeight / scale) }
}

// Если сеть пропала посреди загрузки, браузер до обновления страницы помнит, какие вложенные модули не загрузились. Лишняя
// косая черта даёт всем модулям новые адреса, а nginx её убирает. Проверка вначале не даёт ей копиться, пока окна нет.
async function loadRFB() {
  const probe = await fetch("/live/core/rfb.js").catch(() => undefined)
  if (!probe?.ok) return
  return (await import(`/live/${"/".repeat(attempts++)}core/rfb.js`).catch(() => undefined))?.default
}

async function connect() {
  RFB ??= await loadRFB()
  if (!RFB) return retry()
  rfb = new RFB(screen, `wss://${location.host}/live/websockify`)
  // noVNC просит экран ровно с панель, настройки для другого размера нет. Эти два имени внутренние: сверены с noVNC 1.7.0,
  // которая закреплена в Dockerfile.
  const request = rfb._requestRemoteResize
  rfb._requestRemoteResize = function () {
    this._screenSize = requestedSize
    request.call(this)
    delete this._screenSize
  }
  rfb.background = "transparent"
  rfb.scaleViewport = true
  rfb.qualityLevel = 8
  rfb.resizeSession = true
  rfb.addEventListener("connect", () => setTimeout(watchContent, 300))
  rfb.addEventListener("disconnect", retry)
  rfb.addEventListener("clipboard", (event) => navigator.clipboard.writeText(event.detail.text).catch(() => {}))
}

function retry() {
  rfb = undefined
  setState("lost")
  setTimeout(connect, 2000)
}

// Пока окно Loginom не открыто или свёрнуто, экран в контейнере залит одним цветом, на нём бывает только указатель мыши
// (до 32×32). Щелчок по пустому экрану там возвращает свёрнутое окно.
// Читаем копию: частое чтение самого canvas замедлило бы его отрисовку.
const copy = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })
function watchContent() {
  if (!rfb) return
  const canvas = screen.querySelector("canvas")
  Object.assign(copy.canvas, { width: canvas.width, height: canvas.height })
  copy.drawImage(canvas, 0, 0)
  const pixels = new Uint32Array(copy.getImageData(0, 0, canvas.width, canvas.height).data.buffer)
  let other = 0
  setState(pixels.some((pixel) => pixel !== pixels[0] && ++other > 1024) ? "connected" : "empty")
  setTimeout(watchContent, 1000)
}

// Chromium в контейнере понимает буквы только из раскладок экрана us и ru, а выбрать раскладку должен отправитель.
// Клавиши выбора есть на экране после `setxkbmap us,ru -option grp:win_menu_switch`.
const layouts = { us: 0xfe0c, ru: 0xfe0e }
function chooseLayout(key) {
  if (key.length === 1) rfb?.sendKey(key <= "~" ? layouts.us : layouts.ru)
}

// На Mac сочетания набирают с Cmd, а Chromium в контейнере ждёт Ctrl.
const control = [0xffe3, "ControlLeft"]
function pressWithControl(letter) {
  rfb.sendKey(0xffe9, "MetaLeft", false)
  rfb.sendKey(...control, true)
  chooseLayout(letter)
  rfb.sendKey(letter.charCodeAt(0), `Key${letter.toUpperCase()}`)
  rfb.sendKey(...control, false)
}

// noVNC забирает Ctrl+V себе, и текст из буфера человека не попадает в Loginom. Пропускаем событие вставки браузера,
// отдаём текст окну и только потом нажимаем там Ctrl+V.
let command = false
screen.addEventListener(
  "keydown",
  (event) => {
    const letter = /^Key(.)$/.exec(event.code)?.[1].toLowerCase()
    if (letter === "v" && (event.ctrlKey || event.metaKey) && !event.altKey) {
      command = event.metaKey
      event.stopPropagation()
      return
    }
    if (!letter || !event.metaKey) return chooseLayout(event.key)
    event.stopPropagation()
    event.preventDefault()
    pressWithControl(letter)
  },
  { capture: true },
)
document.addEventListener("paste", (event) => {
  if (!rfb || !screen.contains(document.activeElement)) return
  rfb.clipboardPasteFrom(event.clipboardData.getData("text"))
  if (command) return pressWithControl("v")
  // Ctrl человек ещё держит, поэтому здесь его не отпускаем.
  rfb.sendKey(...control, true)
  chooseLayout("v")
  rfb.sendKey(0x76, "KeyV")
})

if (localStorage["studio.width"]) chat.style.setProperty("--width", `${localStorage["studio.width"]}px`)
showChat(localStorage["studio.open"] !== "closed")
root.dataset.window = "none"
setState("connecting")
connect()
