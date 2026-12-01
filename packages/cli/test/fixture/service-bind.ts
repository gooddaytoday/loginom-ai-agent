import { writeFileSync } from "node:fs"
import { Server } from "node:http"

const marker = process.env.LOGINOM_AI_AGENT_TEST_BIND_FAILURE

if (marker) {
  const listen = Server.prototype.listen
  Server.prototype.listen = function (this: Server, ...args: unknown[]) {
    this.once("error", (error) => {
      if ("code" in error && error.code === "EADDRINUSE") writeFileSync(marker, "")
    })
    return Function.prototype.apply.call(listen, this, args)
  }
}
