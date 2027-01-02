import { Database } from "bun:sqlite"
import { createHash, randomBytes, randomUUID } from "node:crypto"

const hour = 60 * 60_000
const day = 24 * hour

export const sessionLife = 30 * day
export const passwordLength = { min: 10, max: 200 }

const life = { signup: day, reset: hour }

export type User = { id: string; email: string; place: number | null }
export type Ticket = { purpose: "signup" | "reset"; email: string }

type Row = User & { password: string }

/** Only the hash of a link, a session or an invitation is stored: a copy of the database opens nothing. */
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex")
const newSecret = () => randomBytes(32).toString("base64url")

// The least OWASP allows: several people signing in at once must not use up the memory of the portal.
const cost = { algorithm: "argon2id", memoryCost: 19 * 1024, timeCost: 2 } as const

// Keeps the time of an answer the same for an address nobody has.
const nobody = Bun.password.hashSync(newSecret(), cost)

export function readEmail(input: string) {
  const email = input.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/.test(email) ? email : undefined
}

export const validPassword = (password: string) =>
  password.length >= passwordLength.min && password.length <= passwordLength.max

/**
 * People, their sessions and places. An address is proven before anything is stored for it: the password is asked for
 * only behind the link from the letter, so nobody can prepare an account for somebody else's address.
 */
export function openAccounts(path: string, places: readonly number[], now = Date.now) {
  const db = new Database(path, { create: true, strict: true })
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA busy_timeout = 5000")
  db.run("PRAGMA foreign_keys = ON")
  db.run(`
    CREATE TABLE IF NOT EXISTS user (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, place INTEGER UNIQUE,
      time_created INTEGER NOT NULL, time_blocked INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS session (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE, time_expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ticket (
      hash TEXT PRIMARY KEY, purpose TEXT NOT NULL, email TEXT NOT NULL, invite TEXT, time_expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS invite (
      hash TEXT PRIMARY KEY, note TEXT NOT NULL, time_created INTEGER NOT NULL, time_used INTEGER
    ) STRICT;
    -- A place keeps the files and the Loginom account of its person, so it is never given to the next one by itself.
    CREATE TABLE IF NOT EXISTS used_place (place INTEGER PRIMARY KEY) STRICT;
  `)

  const byEmail = db.query<Row, [string]>(
    "SELECT id, email, place, password FROM user WHERE email = ? AND time_blocked IS NULL",
  )
  const byID = db.query<Row, [string]>("SELECT id, email, place, password FROM user WHERE id = ? AND time_blocked IS NULL")
  const freeInvite = db.query<{ hash: string }, [string]>("SELECT hash FROM invite WHERE hash = ? AND time_used IS NULL")
  const ticketOf = db.query<Ticket & { hash: string; invite: string | null }, [string, number]>(
    "SELECT hash, purpose, email, invite FROM ticket WHERE hash = ? AND time_expires > ?",
  )

  /** Gives free places to those who wait, in the order they came. */
  const assign = db.transaction(() => {
    const used = new Set(db.query<{ place: number }, []>("SELECT place FROM used_place").all().map((row) => row.place))
    const free = places.filter((place) => !used.has(place))
    const waiting = db
      .query<{ id: string }, [number]>(
        "SELECT id FROM user WHERE place IS NULL AND time_blocked IS NULL ORDER BY time_created, rowid LIMIT ?",
      )
      .all(free.length)
    waiting.forEach((user, index) => {
      db.run("UPDATE user SET place = ? WHERE id = ?", [free[index], user.id])
      db.run("INSERT INTO used_place VALUES (?)", [free[index]])
    })
  })

  const newSession = (userID: string) => {
    const secret = newSecret()
    db.run("INSERT INTO session VALUES (?, ?, ?)", [digest(secret), userID, now() + sessionLife])
    return secret
  }

  const newTicket = (purpose: Ticket["purpose"], email: string, invite: string | null = null) => {
    const secret = newSecret()
    db.run("INSERT INTO ticket VALUES (?, ?, ?, ?, ?)", [digest(secret), purpose, email, invite, now() + life[purpose]])
    return secret
  }

  const redeem = db.transaction((secret: string, password: string) => {
    const ticket = ticketOf.get(digest(secret), now())
    if (!ticket) return
    const user = byEmail.get(ticket.email)
    // Every other link sent to this address dies with this one.
    db.run("DELETE FROM ticket WHERE email = ?", [ticket.email])

    if (ticket.purpose === "reset") {
      if (!user) return
      db.run("UPDATE user SET password = ? WHERE id = ?", [password, user.id])
      db.run("DELETE FROM session WHERE user_id = ?", [user.id])
      return { session: newSession(user.id), place: user.place }
    }

    if (user) return
    if (ticket.invite !== null) {
      const used = db.run("UPDATE invite SET time_used = ? WHERE hash = ? AND time_used IS NULL", [now(), ticket.invite])
      if (used.changes === 0) return
    }
    const id = randomUUID()
    // A blocked person keeps the address, so the insert can still refuse.
    const added = db.run(
      "INSERT INTO user (id, email, password, time_created) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO NOTHING",
      [id, ticket.email, password, now()],
    )
    if (added.changes === 0) return
    assign()
    return { session: newSession(id), place: byID.get(id)?.place ?? null }
  })

  assign()

  return {
    close: () => db.close(),

    invite(note: string) {
      const secret = newSecret().slice(0, 16)
      db.run("INSERT INTO invite VALUES (?, ?, ?, NULL)", [digest(secret), note, now()])
      return secret
    },
    invited: (code: string) => freeInvite.get(digest(code.trim())) !== null,

    /** The secret of the letter for a new address, or `taken` when a person with it already exists. */
    signUp(email: string, invite?: string) {
      const taken = db.query("SELECT 1 FROM user WHERE email = ?").get(email) !== null
      return taken ? "taken" : { secret: newTicket("signup", email, invite === undefined ? null : digest(invite.trim())) }
    },
    forgot(email: string) {
      return byEmail.get(email) ? { secret: newTicket("reset", email) } : undefined
    },
    ticket(secret: string): Ticket | undefined {
      const found = ticketOf.get(digest(secret), now())
      return found ? { purpose: found.purpose, email: found.email } : undefined
    },
    /** Uses the link up. Nothing happens for a link that is old, used or unknown. */
    async setPassword(secret: string, password: string) {
      if (!this.ticket(secret)) return
      return redeem.immediate(secret, await Bun.password.hash(password, cost)) ?? undefined
    },

    // Checking a password takes a while. Whatever changed it meanwhile wins, here and below: otherwise somebody with the
    // old password could get in past a reset or undo it.
    async signIn(email: string, password: string) {
      const user = byEmail.get(email)
      const right = await Bun.password.verify(password, user?.password ?? nobody)
      return user && right && byID.get(user.id)?.password === user.password ? newSession(user.id) : undefined
    },
    session(secret: string): User | undefined {
      return (
        db
          .query<User, [string, number]>(
            `SELECT user.id, user.email, user.place FROM session JOIN user ON user.id = session.user_id
             WHERE session.hash = ? AND session.time_expires > ? AND user.time_blocked IS NULL`,
          )
          .get(digest(secret), now()) ?? undefined
      )
    },
    signOut: (secret: string) => void db.run("DELETE FROM session WHERE hash = ?", [digest(secret)]),
    /** Ends every other session too. */
    async changePassword(user: User, current: string, next: string) {
      const row = byID.get(user.id)
      if (!row || !(await Bun.password.verify(current, row.password))) return
      const password = await Bun.password.hash(next, cost)
      return db
        .transaction(() => {
          const changed = db.run("UPDATE user SET password = ? WHERE id = ? AND password = ?", [password, user.id, row.password])
          if (changed.changes === 0) return
          db.run("DELETE FROM session WHERE user_id = ?", [user.id])
          return newSession(user.id)
        })
        .immediate()
    },
    async remove(user: User, password: string) {
      const row = byID.get(user.id)
      if (!row || !(await Bun.password.verify(password, row.password))) return false
      const removed = db.run("DELETE FROM user WHERE id = ? AND password = ?", [user.id, row.password])
      if (removed.changes === 0) return false
      db.run("DELETE FROM ticket WHERE email = ?", [user.email])
      return true
    },

    /** How many people came earlier and still have no place. */
    before(user: User) {
      const row = db
        .query<{ count: number }, [string]>(
          `SELECT count(*) AS count FROM user WHERE place IS NULL AND time_blocked IS NULL
           AND (time_created, rowid) < (SELECT time_created, rowid FROM user WHERE id = ?)`,
        )
        .get(user.id)
      return row?.count ?? 0
    },
    people: () =>
      db
        .query<{ email: string; place: number | null; time_created: number; time_blocked: number | null }, []>(
          "SELECT email, place, time_created, time_blocked FROM user ORDER BY time_created",
        )
        .all(),
    block(email: string, blocked: boolean) {
      const found = db.query<{ id: string; place: number | null }, [string]>("SELECT id, place FROM user WHERE email = ?").get(email)
      if (!found) return
      db.run("UPDATE user SET time_blocked = ? WHERE id = ?", [blocked ? now() : null, found.id])
      db.run("DELETE FROM session WHERE user_id = ?", [found.id])
      return found
    },
    /** For a place emptied by hand, together with the folder of its Loginom account. */
    release(place: number) {
      const taken = db.query("SELECT 1 FROM user WHERE place = ?").get(place) !== null
      if (taken) return false
      db.run("DELETE FROM used_place WHERE place = ?", [place])
      assign()
      return true
    },
    sweep() {
      db.run("DELETE FROM session WHERE time_expires <= ?", [now()])
      db.run("DELETE FROM ticket WHERE time_expires <= ?", [now()])
    },
  }
}

export type Accounts = ReturnType<typeof openAccounts>
