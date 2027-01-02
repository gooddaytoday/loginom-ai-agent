import { afterEach, expect, test } from "bun:test"
import { openAccounts } from "../src/accounts"
import type { Letter } from "../src/mail"
import { createPlaces, type State } from "../src/places"
import { servePortal } from "../src/server"

const origin = "https://agent.example"
const password = "correct horse battery"
const servers: ReturnType<typeof servePortal>[] = []
afterEach(() => Promise.all(servers.splice(0).map((server) => server.stop(true))))

function setup(input: { invited?: boolean; places?: number[]; clock?: { now: number } } = {}) {
  const letters: Letter[] = []
  const docker = new Map<number, State>((input.places ?? [1, 2]).map((place) => [place, "stopped"]))
  const accounts = openAccounts(":memory:", [...docker.keys()])
  const places = createPlaces(
    {
      states: async () => new Map(docker),
      start: async (place) => void docker.set(place, "running"),
      stop: async (place) => Boolean(docker.set(place, "stopped")),
    },
    { capacity: 2, idle: 60_000 },
    () => input.clock?.now ?? Date.now(),
  )
  const server = servePortal({
    port: 0, origin, accounts, places, invited: input.invited ?? false, static: `${import.meta.dir}/../static`,
    mail: async (letter) => void letters.push(letter),
  })
  servers.push(server)

  /** A browser: keeps the cookie, follows nothing. */
  const browser = () => {
    const jar = { cookie: "" }
    const ask = async (path: string, init: RequestInit = {}) => {
      const response = await fetch(new URL(path, server.url), {
        ...init,
        redirect: "manual",
        headers: { ...(jar.cookie && { cookie: jar.cookie }), ...init.headers },
      })
      const set = response.headers.get("set-cookie")
      if (set) jar.cookie = set.split(";")[0]
      return response
    }
    const post = (path: string, fields: Record<string, string> = {}, headers: Record<string, string> = { origin }) =>
      ask(path, { method: "POST", body: new URLSearchParams(fields), headers })
    return { jar, ask, post }
  }
  /** Letters leave after the answer. */
  const settled = () => Bun.sleep(80)
  const lastLink = async () => {
    await settled()
    return /https:\S+/.exec(letters.at(-1)?.text ?? "")?.[0].replace(origin, "") ?? ""
  }
  const lastSecret = async () => new URL(await lastLink(), origin).searchParams.get("secret") ?? ""
  const join = async (email: string) => {
    const person = browser()
    await person.post("/account/register", { email })
    const secret = await lastSecret()
    await person.post("/account/password", { secret, password })
    return person
  }
  return { accounts, places, docker, letters, browser, lastLink, lastSecret, settled, join }
}

test("a person registers by letter and gets into the own place", async () => {
  const { places, browser, letters, lastLink, lastSecret } = setup()
  const person = browser()
  const where = async () => {
    const response = await person.ask("/check")
    return [response.status, response.headers.get("x-go")]
  }
  expect(await where()).toEqual([403, "/account/login"])
  expect(await (await person.post("/account/register", { email: "Anna@Example.com" })).text()).toContain("Проверьте почту")
  const link = await lastLink()
  expect(letters[0]).toMatchObject({ to: "anna@example.com", subject: "Регистрация в Loginom AI Agent" })

  const form = await person.ask(link)
  expect(await form.text()).toContain("anna@example.com")
  const secret = await lastSecret()
  expect((await person.post("/account/password", { secret, password: "short" })).status).toBe(400)
  const done = await person.post("/account/password", { secret, password })
  expect([done.status, done.headers.get("location")]).toEqual([303, "/account/wait"])
  expect(done.headers.get("set-cookie")).toMatch(/^__Host-agent=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/)

  expect(await where()).toEqual([403, "/account/wait"])
  expect(await (await person.post("/account/open")).json()).toEqual({ state: "starting" })
  await places.refresh()
  expect(await (await person.post("/account/open")).json()).toEqual({ state: "ready" })
  expect(await (await person.ask("/account/alive")).json()).toEqual({ state: "ready" })
  const check = await person.ask("/check", { headers: { "x-place": "2" } })
  expect([check.status, check.headers.get("x-place")]).toEqual([204, "1"])
})

test("the answer does not tell whether an address is known", async () => {
  const { browser, join, letters, settled } = setup()
  await join("anna@example.com")
  const stranger = browser()
  const answer = async (path: string, email: string) =>
    (await (await stranger.post(path, { email })).text()).replaceAll(email, "")
  expect(await answer("/account/register", "anna@example.com")).toBe(await answer("/account/register", "boris@example.com"))
  expect(await answer("/account/forgot", "anna@example.com")).toBe(await answer("/account/forgot", "nobody@example.com"))
  await settled()
  expect(letters.map((letter) => letter.to)).toEqual(["anna@example.com", "anna@example.com", "boris@example.com", "anna@example.com"])

  const wrong = async (email: string) =>
    (await (await stranger.post("/account/login", { email, password: "wrong password" })).text()).replaceAll(email, "")
  expect(await wrong("anna@example.com")).toBe(await wrong("nobody@example.com"))
})

test("registration without an invitation is refused while it is closed", async () => {
  const { accounts, browser, letters, settled } = setup({ invited: true })
  const person = browser()
  expect((await person.post("/account/register", { email: "a@example.com" })).status).toBe(400)
  expect((await person.post("/account/register", { email: "a@example.com", invite: "guess" })).status).toBe(400)
  expect(letters).toEqual([])
  const invite = accounts.invite("Анна")
  expect((await person.post("/account/register", { email: "a@example.com", invite })).status).toBe(200)
  await settled()
  expect(letters).toHaveLength(1)
})

test("a form from another site changes nothing", async () => {
  const { join } = setup()
  const person = await join("anna@example.com")
  const foreign: Record<string, string>[] = [{ origin: "https://evil.example" }, { origin: "null" }, {}]
  for (const headers of foreign) {
    for (const path of ["/account/logout", "/account/open", "/account/delete", "/account/login"])
      expect((await person.post(path, { password }, headers)).status).toBe(403)
  }
  expect((await person.ask("/account/profile")).status).toBe(200)
})

test("guessing a password and filling a mailbox stop, and nobody is locked out by a stranger", async () => {
  const { browser, join, letters, settled } = setup()
  await join("anna@example.com")
  const stranger = browser()
  const from = (ip: string) => ({ origin, "x-real-ip": ip })
  const signIn = (ip: string, password: string) => stranger.post("/account/login", { email: "anna@example.com", password }, from(ip))
  for (let index = 0; index < 10; index++) await signIn("192.0.2.1", "wrong password")
  const late = await signIn("192.0.2.1", password)
  expect([late.status, await late.text()]).toEqual([400, expect.stringContaining("Слишком много попыток")])
  expect((await signIn("192.0.2.2", password)).status).toBe(303)

  for (let index = 0; index < 6; index++) await stranger.post("/account/forgot", { email: "anna@example.com" }, from("192.0.2.1"))
  await settled()
  expect(letters).toHaveLength(4)
  await stranger.post("/account/forgot", { email: "anna@example.com" }, from("192.0.2.2"))
  await settled()
  expect(letters).toHaveLength(5)
})

test("leaving, a new password and a removed profile close the door", async () => {
  const { docker, join, lastSecret, browser, places } = setup()
  const anna = await join("anna@example.com")
  const old = anna.jar.cookie
  await anna.post("/account/open")
  await places.refresh()
  expect((await anna.ask("/check")).status).toBe(204)

  const other = browser()
  await other.post("/account/forgot", { email: "anna@example.com" })
  const secret = await lastSecret()
  await other.post("/account/password", { secret, password: "another password" })
  expect((await anna.ask("/check")).headers.get("x-go")).toBe("/account/login")
  expect(docker.get(1)).toBe("stopped")

  // An open window does not ask again, so a changed password has to close the place.
  await other.post("/account/open")
  await places.refresh()
  const before = other.jar.cookie
  expect(await (await other.post("/account/change", { current: "another password", next: "third password" })).text()).toContain("Пароль изменён")
  expect(docker.get(1)).toBe("stopped")
  expect((await other.ask("/account/profile", { headers: { cookie: before } })).status).toBe(303)

  const fresh = other.jar.cookie
  expect(fresh).not.toBe(old)
  expect((await other.post("/account/logout")).headers.get("set-cookie")).toContain("Max-Age=0")
  expect((await other.ask("/check", { headers: { cookie: fresh } })).headers.get("x-go")).toBe("/account/login")

  const boris = await join("boris@example.com")
  expect((await boris.post("/account/delete", { password: "wrong password" })).status).toBe(400)
  expect(await (await boris.post("/account/delete", { password })).text()).toContain("Профиль удалён")
  expect((await boris.post("/account/login", { email: "boris@example.com", password })).status).toBe(400)
})

test("a forgotten tab does not keep a place, a click does", async () => {
  const clock = { now: 0 }
  const { docker, join, places } = setup({ clock })
  const person = await join("anna@example.com")
  await person.post("/account/open")
  await places.refresh()
  clock.now += 50_000
  await person.post("/account/ping")
  clock.now += 50_000
  await person.ask("/check")
  await person.ask("/account/alive")
  await places.sweep()
  expect(docker.get(1)).toBe("running")

  clock.now += 50_000
  await person.ask("/check")
  await person.ask("/account/alive")
  await places.sweep()
  expect(docker.get(1)).toBe("stopped")
  expect(await (await person.ask("/account/alive")).json()).toEqual({ state: "paused" })
  expect(await (await person.ask("/account/paused")).text()).toContain("Продолжить работу")
})

test("text from a person never becomes markup", async () => {
  const { browser } = setup()
  const body = await (await browser().post("/account/login", { email: `"><script>alert(1)</script>`, password })).text()
  expect(body).not.toContain("<script>alert")
  expect(body).toContain("&#60;script&#62;")
})
