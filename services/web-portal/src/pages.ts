export * as Pages from "./pages"

import { passwordLength, type User } from "./accounts"

const html = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

const headers = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  // The address of the page from a letter holds a secret, and even our own log must not get it with the next request.
  // `no-referrer` would also take away the origin of forms.
  "referrer-policy": "strict-origin",
  // Pages of a place share this address. None of them can hold a window with these pages.
  "cross-origin-opener-policy": "same-origin",
  "x-content-type-options": "nosniff",
}

function page(title: string, body: string, status = 200, extra: Record<string, string> = {}) {
  return new Response(
    `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${html(title)} — Loginom AI Agent</title>
    <link rel="icon" href="/account/static/logo.svg" />
    <link rel="stylesheet" href="/account/static/portal.css" />
  </head>
  <body>
    <main>
      <div class="brand"><img src="/account/static/logo.svg" alt="" width="32" height="32" />Loginom AI Agent</div>
      <h1>${html(title)}</h1>
      ${body}
    </main>
  </body>
</html>
`,
    { status, headers: { ...headers, ...extra } },
  )
}

const alert = (text?: string) => (text ? `<p class="alert" role="alert">${html(text)}</p>` : "")

const email = (value = "") =>
  `<label>Почта<input type="email" name="email" autocomplete="username" required maxlength="254" value="${html(value)}" /></label>`

const newPassword = (name: string, label: string) =>
  `<label>${label}<input type="password" name="${name}" autocomplete="new-password" required
    minlength="${passwordLength.min}" maxlength="${passwordLength.max}" /></label>
  <p class="hint">Не короче ${passwordLength.min} знаков.</p>`

const currentPassword = (name: string, label = "Пароль") =>
  `<label>${label}<input type="password" name="${name}" autocomplete="current-password" required maxlength="${passwordLength.max}" /></label>`

export const signIn = (input: { error?: string; email?: string } = {}) =>
  page(
    "Вход",
    `${alert(input.error)}
    <form method="post" action="/account/login">
      ${email(input.email)}
      ${currentPassword("password")}
      <button>Войти</button>
    </form>
    <p class="links"><a href="/account/forgot">Забыли пароль?</a><a href="/account/register">Регистрация</a></p>`,
    input.error ? 400 : 200,
  )

export const register = (input: { invited: boolean; error?: string; email?: string; code?: string }) =>
  page(
    "Регистрация",
    `${alert(input.error)}
    ${input.invited ? "<p>Пока регистрация только по приглашениям.</p>" : ""}
    <form method="post" action="/account/register">
      ${email(input.email)}
      ${input.invited ? `<label>Код приглашения<input name="invite" required maxlength="64" autocomplete="off" spellcheck="false" value="${html(input.code ?? "")}" /></label>` : ""}
      <button>Получить письмо</button>
    </form>
    <p class="links"><a href="/account/login">Уже есть вход</a></p>`,
    input.error ? 400 : 200,
  )

export const forgot = (input: { error?: string } = {}) =>
  page(
    "Новый пароль",
    `${alert(input.error)}
    <p>Пришлём ссылку, по которой можно задать новый пароль.</p>
    <form method="post" action="/account/forgot">
      ${email()}
      <button>Получить письмо</button>
    </form>
    <p class="links"><a href="/account/login">Вернуться ко входу</a></p>`,
    input.error ? 400 : 200,
  )

/** The same for a known and an unknown address. */
export const letterSent = (to: string) =>
  page(
    "Проверьте почту",
    `<p>Если адрес <b>${html(to)}</b> подходит, на него придёт письмо со ссылкой. Обычно это занимает минуту.</p>
    <p class="hint">Письма нет? Загляните в «Спам».</p>
    <p class="links"><a href="/account/login">Вернуться ко входу</a></p>`,
  )

export const password = (input: { secret: string; purpose: "signup" | "reset"; email: string; error?: string }) =>
  page(
    input.purpose === "signup" ? "Придумайте пароль" : "Новый пароль",
    `${alert(input.error)}
    <p>Для входа с адресом <b>${html(input.email)}</b>.</p>
    <form method="post" action="/account/password">
      <input type="hidden" name="secret" value="${html(input.secret)}" />
      <input type="hidden" name="email" autocomplete="username" value="${html(input.email)}" />
      ${newPassword("password", "Пароль")}
      <button>${input.purpose === "signup" ? "Зарегистрироваться" : "Сохранить"}</button>
    </form>`,
    input.error ? 400 : 200,
  )

export const badLink = () =>
  page(
    "Ссылка не подошла",
    `<p>Она уже использована или устарела. Запросите новую.</p>
    <p class="links"><a href="/account/register">Регистрация</a><a href="/account/forgot">Новый пароль</a></p>`,
    410,
  )

export const wait = () =>
  page(
    "Открываем ваше место",
    `<p id="wait" role="status">Обычно это занимает несколько секунд.</p>
    <div class="bar"></div>
    <noscript><p class="alert">Для работы нужен JavaScript.</p></noscript>
    <p class="links"><a href="/account/profile">Профиль</a></p>
    <script type="module" src="/account/static/wait.js"></script>`,
  )

export const paused = () =>
  page(
    "Место на паузе",
    `<p>Вы давно ничего не делали, и место освободилось для других. Разговоры и сохранённые сценарии на месте.</p>
    <p class="links"><a href="/account/wait">Продолжить работу</a></p>`,
  )

export const profile = (user: User, input: { error?: string; done?: string } = {}) =>
  page(
    "Профиль",
    `${alert(input.error)}${input.done ? `<p class="done" role="status">${html(input.done)}</p>` : ""}
    <p>Вы вошли как <b>${html(user.email)}</b>.</p>
    <p class="links"><a href="/studio/">Открыть Loginom AI Agent</a></p>
    <form method="post" action="/account/logout"><button class="quiet">Выйти</button></form>
    <details>
      <summary>Сменить пароль</summary>
      <form method="post" action="/account/change">
        ${currentPassword("current", "Нынешний пароль")}
        ${newPassword("next", "Новый пароль")}
        <button>Сменить</button>
        <p class="hint">На других устройствах придётся войти заново. Окно Loginom закроется, сначала сохраните сценарий.</p>
      </form>
    </details>
    <details>
      <summary>Удалить профиль</summary>
      <form method="post" action="/account/delete">
        <p>Разговоры, сценарии и файлы станут недоступны. Вернуть их будет нельзя.</p>
        ${currentPassword("password")}
        <button class="danger">Удалить навсегда</button>
      </form>
    </details>`,
    input.error ? 400 : 200,
  )

export const removed = (cookie: string) =>
  page("Профиль удалён", `<p class="links"><a href="/account/login">На страницу входа</a></p>`, 200, { "set-cookie": cookie })

export const refused = (text: string, status: number) =>
  page("Не получилось", `<p>${html(text)}</p><p class="links"><a href="/account/login">На страницу входа</a></p>`, status)
