import { expect, test } from "bun:test"
import { openAccounts, readEmail, sessionLife } from "../src/accounts"

const start = Date.UTC(2027, 0, 2)
const password = "correct horse battery"

function setup(places = [1, 2]) {
  const clock = { now: start }
  return { clock, accounts: openAccounts(":memory:", places, () => clock.now) }
}

async function join(accounts: ReturnType<typeof openAccounts>, email: string) {
  const result = accounts.signUp(email, accounts.invite(email))
  if (result === "taken") throw new Error("taken")
  const joined = await accounts.setPassword(result.secret, password)
  const user = joined && accounts.session(joined.session)
  if (!user) throw new Error("not joined")
  return { user, session: joined.session }
}

test("nothing exists for an address until its owner opens the letter and sets a password", async () => {
  const { accounts } = setup()
  const result = accounts.signUp("a@example.com", accounts.invite(""))
  expect(accounts.people()).toEqual([])
  expect(await accounts.signIn("a@example.com", password)).toBeUndefined()

  if (result === "taken") throw new Error("taken")
  expect(accounts.ticket(result.secret)).toEqual({ purpose: "signup", email: "a@example.com" })
  const joined = await accounts.setPassword(result.secret, password)
  expect(accounts.session(joined?.session ?? "")).toMatchObject({ email: "a@example.com", place: 1 })
  expect(accounts.signUp("a@example.com")).toBe("taken")
})

test("a link works once and only until its time", async () => {
  const { accounts, clock } = setup()
  const first = accounts.signUp("a@example.com")
  const second = accounts.signUp("a@example.com")
  if (first === "taken" || second === "taken") throw new Error("taken")
  expect(await accounts.setPassword(first.secret, password)).toBeDefined()
  expect(await accounts.setPassword(first.secret, "another password")).toBeUndefined()
  expect(await accounts.setPassword(second.secret, "another password")).toBeUndefined()

  const reset = accounts.forgot("a@example.com")
  clock.now += 61 * 60_000
  expect(accounts.ticket(reset?.secret ?? "")).toBeUndefined()
  expect(await accounts.setPassword(reset?.secret ?? "", "another password")).toBeUndefined()
  expect(await accounts.signIn("a@example.com", password)).toBeDefined()
})

test("an invitation lets in one person, whoever finishes first", async () => {
  const { accounts } = setup()
  const code = accounts.invite("for one")
  const first = accounts.signUp("a@example.com", code)
  const second = accounts.signUp("b@example.com", code)
  if (first === "taken" || second === "taken") throw new Error("taken")
  const results = await Promise.all([
    accounts.setPassword(first.secret, password),
    accounts.setPassword(second.secret, password),
  ])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(accounts.people()).toHaveLength(1)
  expect(accounts.invited(code)).toBe(false)
})

test("a new password ends every session, a wrong one changes nothing", async () => {
  const { accounts } = setup()
  const { user, session } = await join(accounts, "a@example.com")
  const other = (await accounts.signIn("a@example.com", password)) ?? ""
  expect(await accounts.changePassword(user, "wrong password", "another password")).toBeUndefined()
  expect(accounts.session(other)).toBeDefined()

  const changed = (await accounts.changePassword(user, password, "another password")) ?? ""
  expect([session, other].map((old) => accounts.session(old))).toEqual([undefined, undefined])
  expect(accounts.session(changed)).toBeDefined()

  const reset = accounts.forgot("a@example.com")
  await accounts.setPassword(reset?.secret ?? "", "third password")
  expect(accounts.session(changed)).toBeUndefined()
  expect(await accounts.signIn("a@example.com", "another password")).toBeUndefined()
  expect(await accounts.signIn("a@example.com", "third password")).toBeDefined()
})

test("whoever still has the old password cannot undo a reset that is under way", async () => {
  const { accounts } = setup()
  const { user } = await join(accounts, "a@example.com")
  const reset = accounts.forgot("a@example.com")?.secret ?? ""
  // All of them check the old password before the reset is stored and finish after it.
  const late = Promise.all([
    accounts.changePassword(user, password, "password of a thief"),
    accounts.signIn("a@example.com", password),
    accounts.remove(user, password),
  ])
  const mine = await accounts.setPassword(reset, "password of the owner")
  const [changed, signedIn, removed] = await late
  const open = [changed, signedIn].filter((session) => session !== undefined && accounts.session(session))

  // Either order is fine, but the reset always wins.
  if (!removed) expect(accounts.session(mine?.session ?? "")).toBeDefined()
  expect(open).toEqual([])
  expect(await accounts.signIn("a@example.com", "password of a thief")).toBeUndefined()
})

test("a session ends by time, by leaving and by blocking", async () => {
  const { accounts, clock } = setup()
  const { session } = await join(accounts, "a@example.com")
  const left = (await accounts.signIn("a@example.com", password)) ?? ""
  accounts.signOut(left)
  expect(accounts.session(left)).toBeUndefined()

  accounts.block("a@example.com", true)
  expect(accounts.session(session)).toBeUndefined()
  expect(await accounts.signIn("a@example.com", password)).toBeUndefined()
  expect(accounts.forgot("a@example.com")).toBeUndefined()
  expect(accounts.signUp("a@example.com")).toBe("taken")

  accounts.block("a@example.com", false)
  const again = (await accounts.signIn("a@example.com", password)) ?? ""
  clock.now += sessionLife + 1
  expect(accounts.session(again)).toBeUndefined()
})

test("places go in the order people came and never pass from one person to the next by themselves", async () => {
  const { accounts, clock } = setup([7])
  const first = await join(accounts, "a@example.com")
  clock.now += 1
  const second = await join(accounts, "b@example.com")
  clock.now += 1
  const third = await join(accounts, "c@example.com")
  expect([first, second, third].map(({ user }) => user.place)).toEqual([7, null, null])
  expect([second, third].map(({ user }) => accounts.before(user))).toEqual([0, 1])

  expect(accounts.release(7)).toBe(false)
  expect(await accounts.remove(first.user, "wrong password")).toBe(false)
  expect(await accounts.remove(first.user, password)).toBe(true)
  expect(accounts.session(second.session)?.place).toBeNull()

  expect(accounts.release(7)).toBe(true)
  expect(accounts.session(second.session)?.place).toBe(7)
  expect(accounts.session(third.session)?.place).toBeNull()
})

test("an address cannot carry a second header or a second recipient", () => {
  expect(readEmail("  Anna@Example.COM ")).toBe("anna@example.com")
  expect(
    ["", "anna", "anna@example", "a@b.c, d@e.f", "a@b.c\nBcc: d@e.f", "<a@b.c>", `${"a".repeat(250)}@b.co`].map(readEmail),
  ).toEqual(Array(7).fill(undefined))
})
