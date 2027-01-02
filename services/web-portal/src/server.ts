import { passwordLength, readEmail, sessionLife, validPassword, type Accounts, type User } from "./accounts"
import { createLimit } from "./limit"
import type { Letter } from "./mail"
import { Pages } from "./pages"
import type { Places } from "./places"

const minute = 60_000
const cookieName = "__Host-agent"

type Input = {
  port: number
  hostname?: string
  /** The address people open, for links in letters and for the check where a form came from. */
  origin: string
  accounts: Accounts
  places: Places
  mail: (letter: Letter) => Promise<void>
  /** Only people with an invitation can register. */
  invited: boolean
  static: string
}

const cookie = (secret: string, age: number) =>
  `${cookieName}=${secret}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`

const go = (path: string, secret?: string) =>
  new Response(null, {
    status: 303,
    headers: {
      location: path,
      "cache-control": "no-store",
      ...(secret === undefined ? {} : { "set-cookie": cookie(secret, secret ? sessionLife / 1000 : 0) }),
    },
  })

export function servePortal(input: Input) {
  const { accounts, places } = input
  // Counted for an address together with the network it is asked from, or anybody could lock somebody else out. The
  // second limit holds back many networks at once.
  const letters = { own: createLimit(3, 60 * minute), all: createLimit(20, 60 * minute) }
  const attempts = { own: createLimit(10, 15 * minute), all: createLimit(200, 15 * minute) }
  const allow = (limits: typeof letters, email: string, request: Bun.BunRequest) =>
    limits.own.allow(`${email} ${request.headers.get("x-real-ip") ?? ""}`) && limits.all.allow(email)
  const forget = (email: string, request: Bun.BunRequest) =>
    attempts.own.forget(`${email} ${request.headers.get("x-real-ip") ?? ""}`)
  const tooMany = "Слишком много попыток. Подождите 15 минут."
  const shortPassword = `Пароль должен быть не короче ${passwordLength.min} знаков.`

  const secretOf = (request: Bun.BunRequest) => request.cookies.get(cookieName) ?? undefined
  const userOf = (request: Bun.BunRequest) => {
    const secret = secretOf(request)
    return secret === undefined ? undefined : accounts.session(secret)
  }

  // The address is looked up after the answer has left: the time of the answer would tell whether it is known.
  const send = (email: string, request: Bun.BunRequest, write: () => Omit<Letter, "to"> | undefined) => {
    if (!allow(letters, email, request)) return
    setTimeout(() => {
      const letter = write()
      if (!letter) return
      input
        .mail({ to: email, ...letter })
        .catch((error: unknown) => console.error("letter failed", error instanceof Error ? error.message : ""))
    }, 50)
  }
  const link = (secret: string) => `${input.origin}/account/password?secret=${secret}`

  /** A form of this site, read once. Everything that changes something goes through here. */
  const form =
    (act: (fields: (name: string) => string, request: Bun.BunRequest) => Promise<Response> | Response) =>
    async (request: Bun.BunRequest) => {
      if (request.headers.get("origin") !== input.origin) return Pages.refused("Откройте страницу заново.", 403)
      const data = await request.formData().catch(() => undefined)
      if (!data) return Pages.refused("Откройте страницу заново.", 400)
      return act((name) => {
        const value = data.get(name)
        return typeof value === "string" ? value : ""
      }, request)
    }

  const signedIn = (
    act: (user: User, fields: (name: string) => string, request: Bun.BunRequest) => Promise<Response> | Response,
  ) => form((fields, request) => {
    const user = userOf(request)
    return user ? act(user, fields, request) : go("/account/login")
  })

  /** The same for a page that asks by itself. */
  const asked = (act: (user: User) => Promise<Response> | Response) => (request: Bun.BunRequest) => {
    if (request.headers.get("origin") !== input.origin) return new Response(null, { status: 403 })
    const user = userOf(request)
    return user ? act(user) : new Response(null, { status: 401 })
  }

  const file = (name: string) => new Response(Bun.file(`${input.static}/${name}`), { headers: { "cache-control": "max-age=3600" } })

  return Bun.serve({
    port: input.port,
    hostname: input.hostname ?? "127.0.0.1",
    maxRequestBodySize: 16 * 1024,
    // A new password waits until the place has stopped, up to 20 seconds. Bun gives up after 10.
    idleTimeout: 60,
    routes: {
      // nginx asks this before every request to a place. It is not reachable from outside. Always 403: nginx keeps 401 for
      // its own password.
      "/check": (request) => {
        const user = userOf(request)
        const away = (path: string) => new Response(null, { status: 403, headers: { "x-go": path } })
        if (!user) return away("/account/login")
        if (user.place === null || !places.ready(user.place)) return away("/account/wait")
        return new Response(null, { status: 204, headers: { "x-place": String(user.place) } })
      },

      "/account/static/portal.css": () => file("portal.css"),
      "/account/static/wait.js": () => file("wait.js"),
      "/account/static/logo.svg": () => file("logo.svg"),
      "/account/static/SourceSansPro-Regular.woff2": () => file("SourceSansPro-Regular.woff2"),
      "/account/static/SourceSansPro-Semibold.woff2": () => file("SourceSansPro-Semibold.woff2"),

      "/account/": (request) => go(userOf(request) ? "/account/wait" : "/account/login"),
      "/account/login": {
        GET: (request) => (userOf(request) ? go("/account/wait") : Pages.signIn()),
        POST: form(async (fields, request) => {
          const email = readEmail(fields("email"))
          const wrong = () => Pages.signIn({ error: "Почта или пароль не подошли.", email: fields("email").slice(0, 254) })
          if (!email || fields("password").length > passwordLength.max) return wrong()
          if (!allow(attempts, email, request))
            return Pages.signIn({ error: "Слишком много попыток. Подождите 15 минут или задайте новый пароль.", email })
          const session = await accounts.signIn(email, fields("password"))
          if (!session) return wrong()
          forget(email, request)
          return go("/account/wait", session)
        }),
      },
      "/account/register": {
        GET: () => Pages.register({ invited: input.invited }),
        POST: form((fields, request) => {
          const email = readEmail(fields("email"))
          const code = input.invited ? fields("invite") : undefined
          const again = (error: string) =>
            Pages.register({ invited: input.invited, error, email: fields("email").slice(0, 254), code: code?.slice(0, 64) })
          if (!email) return again("Проверьте адрес почты.")
          if (code !== undefined && !accounts.invited(code)) return again("Код приглашения не подошёл.")
          send(email, request, () => {
            const result = accounts.signUp(email, code)
            return result === "taken"
              ? {
                  subject: "Вы уже зарегистрированы в Loginom AI Agent",
                  text: `Здравствуйте!\n\nС вашим адресом пытались зарегистрироваться, но вход с ним уже есть: ${input.origin}/account/login\n\nЗабыли пароль? Задайте новый: ${input.origin}/account/forgot\n\nЕсли это были не вы, ничего делать не нужно.\n`,
                }
              : {
                  subject: "Регистрация в Loginom AI Agent",
                  text: `Здравствуйте!\n\nЧтобы закончить регистрацию, откройте ссылку и придумайте пароль:\n${link(result.secret)}\n\nСсылка работает сутки. Если вы не регистрировались, ничего делать не нужно.\n`,
                }
          })
          return Pages.letterSent(email)
        }),
      },
      "/account/forgot": {
        GET: () => Pages.forgot(),
        POST: form((fields, request) => {
          const email = readEmail(fields("email"))
          if (!email) return Pages.forgot({ error: "Проверьте адрес почты." })
          send(email, request, () => {
            const result = accounts.forgot(email)
            if (!result) return
            return {
              subject: "Новый пароль в Loginom AI Agent",
              text: `Здравствуйте!\n\nЧтобы задать новый пароль, откройте ссылку:\n${link(result.secret)}\n\nСсылка работает час. Если вы этого не просили, ничего делать не нужно: пароль останется прежним.\n`,
            }
          })
          return Pages.letterSent(email)
        }),
      },
      "/account/password": {
        // Opening the link changes nothing: mail filters open links too.
        GET: (request) => {
          const secret = new URL(request.url).searchParams.get("secret") ?? ""
          const ticket = accounts.ticket(secret)
          return ticket ? Pages.password({ secret, ...ticket }) : Pages.badLink()
        },
        POST: form(async (fields, request) => {
          const secret = fields("secret")
          const ticket = accounts.ticket(secret)
          if (!ticket) return Pages.badLink()
          if (!validPassword(fields("password"))) return Pages.password({ secret, ...ticket, error: shortPassword })
          const result = await accounts.setPassword(secret, fields("password"))
          if (!result) return Pages.badLink()
          forget(ticket.email, request)
          // Whoever still holds the old session may have an open window. Stopping the place closes it.
          if (ticket.purpose === "reset" && result.place !== null) await places.close(result.place, true)
          return go("/account/wait", result.session)
        }),
      },

      "/account/wait": (request) => (userOf(request) ? Pages.wait() : go("/account/login")),
      "/account/open": {
        POST: asked(async (user) => {
          if (user.place === null) return Response.json({ state: "none", before: accounts.before(user) })
          return Response.json(await places.open(user.place))
        }),
      },
      "/account/paused": (request) => (userOf(request) ? Pages.paused() : go("/account/login")),
      // The open page asks whether it still has a place. That is not work: a forgotten tab must not keep one.
      "/account/alive": (request) => {
        const user = userOf(request)
        if (!user) return Response.json({ state: "out" })
        return Response.json({ state: user.place !== null && places.ready(user.place) ? "ready" : "paused" })
      },
      // The person clicked or typed.
      "/account/ping": {
        POST: asked((user) => {
          if (user.place !== null) places.touch(user.place)
          return new Response(null, { status: 204 })
        }),
      },

      "/account/profile": (request) => {
        const user = userOf(request)
        return user ? Pages.profile(user) : go("/account/login")
      },
      "/account/logout": {
        POST: form((_, request) => {
          const secret = secretOf(request)
          if (secret !== undefined) accounts.signOut(secret)
          return go("/account/login", "")
        }),
      },
      "/account/change": {
        POST: signedIn(async (user, fields, request) => {
          if (!validPassword(fields("next"))) return Pages.profile(user, { error: shortPassword })
          if (!allow(attempts, user.email, request)) return Pages.profile(user, { error: tooMany })
          const session = await accounts.changePassword(user, fields("current").slice(0, passwordLength.max), fields("next"))
          if (!session) return Pages.profile(user, { error: "Нынешний пароль не подошёл." })
          forget(user.email, request)
          // An open window of somebody with the old session would stay open. So would ours, hence the warning on the page.
          if (user.place !== null) await places.close(user.place, true)
          const response = Pages.profile(user, { done: "Пароль изменён." })
          response.headers.set("set-cookie", cookie(session, sessionLife / 1000))
          return response
        }),
      },
      "/account/delete": {
        POST: signedIn(async (user, fields, request) => {
          if (!allow(attempts, user.email, request)) return Pages.profile(user, { error: tooMany })
          if (!(await accounts.remove(user, fields("password").slice(0, passwordLength.max))))
            return Pages.profile(user, { error: "Пароль не подошёл." })
          if (user.place !== null) await places.close(user.place, true)
          return Pages.removed(cookie("", 0))
        }),
      },
    },
    fetch: () => Pages.refused("Такой страницы нет.", 404),
    error(error) {
      console.error(error)
      return Pages.refused("Сервис не ответил. Попробуйте ещё раз через минуту.", 502)
    },
  })
}
