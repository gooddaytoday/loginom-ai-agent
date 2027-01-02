import { openAccounts } from "./accounts"
import { createMail } from "./mail"
import { connectHelper, createPlaces } from "./places"
import { servePortal } from "./server"

const env = process.env
const required = (name: string) => {
  const value = env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const numbers = required("PORTAL_PLACES").split(",").map(Number)
if (!numbers.every(Number.isSafeInteger)) throw new Error("PORTAL_PLACES must be numbers")
const capacity = Number(required("PORTAL_CAPACITY"))
if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error("PORTAL_CAPACITY must be a number")

const accounts = openAccounts(required("PORTAL_DATABASE"), numbers)
const places = createPlaces(connectHelper(required("HELPER_SOCKET")), {
  capacity,
  idle: Number(env.PORTAL_IDLE_MINUTES ?? 60) * 60_000,
})
await places.refresh()

const report = (error: unknown) => console.error(error instanceof Error ? error.message : error)
setInterval(() => void places.refresh().catch(report), 2_000)
setInterval(() => {
  accounts.sweep()
  void places.sweep().catch(report)
}, 30_000)

const server = servePortal({
  port: Number(env.PORTAL_PORT ?? 8080),
  hostname: "0.0.0.0",
  origin: required("PORTAL_ORIGIN"),
  accounts,
  places,
  mail: createMail(env),
  // Open only when somebody says so.
  invited: env.PORTAL_REGISTRATION !== "open",
  static: env.PORTAL_STATIC ?? `${import.meta.dir}/../static`,
})
console.log(`portal: ${server.url}, places ${numbers.join(", ")}, at once ${capacity}`)
