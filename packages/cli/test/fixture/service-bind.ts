import { Service } from "@opencode/client/effect/service"
import { Effect } from "effect"
import { renameSync, writeFileSync } from "node:fs"
import { Server } from "node:http"

const marker = process.env.LOGINOM_AI_AGENT_TEST_BIND_FAILURE
const registration = process.env.LOGINOM_AI_AGENT_TEST_BIND_REGISTRATION
const incumbent = process.env.LOGINOM_AI_AGENT_TEST_BIND_INCUMBENT
let occupied = false

if (marker) {
  const listen = Server.prototype.listen
  Server.prototype.listen = function (this: Server, ...args: unknown[]) {
    this.once("error", (error) => {
      if ("code" in error && error.code === "EADDRINUSE") {
        occupied = true
        writeFileSync(marker, "")
      }
    })
    return Function.prototype.apply.call(listen, this, args)
  }
}

if (registration && incumbent) {
  const probe = Service.incumbent
  Service.incumbent = (options) =>
    probe(options).pipe(
      Effect.tap((found) =>
        Effect.sync(() => {
          if (!occupied || options.file !== registration || found) return
          // Publish after the contender's post-bind probe has missed the registration.
          writeFileSync(registration + ".tmp", incumbent, { mode: 0o600 })
          renameSync(registration + ".tmp", registration)
        }),
      ),
    )
}
