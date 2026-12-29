import path from "node:path"
import { childEnvironment } from "./child-environment"
import { evalsRoot } from "./config"
import { EvalFailure } from "./fail"

export class UnverifiedRunnerAuth extends EvalFailure {}

/** Call from the controller holding the native profile or judge lease. */
export async function checkRunnerAuth(role: "builder" | "judge", binding: string | undefined, store: string) {
  if (binding === undefined) return
  const registry = process.env.RUNNER_AUTH_REGISTRY
  const probe = await Bun.$`/usr/bin/python3 -I ${path.join(evalsRoot, "ops/runner-auth")} check --role ${role} --binding ${binding} --expect-store ${store}`
    .env({ ...childEnvironment(process.env), ...(registry && { RUNNER_AUTH_REGISTRY: registry }) }).quiet().nothrow().catch(() => undefined)
  if (!probe) throw new UnverifiedRunnerAuth("RUNNER_AUTH_CHECK_FAILED", 2)
  if (probe.exitCode === 0 && !probe.stdout.length && !probe.stderr.length) return
  const status = /^runner-auth: (busy|enrolling|unverified|blocked|enrollment_required)\n$/.exec(probe.stderr.toString())?.[1]
  if (!probe.stdout.length && status && probe.exitCode === (["busy", "enrolling", "unverified"].includes(status) ? 75 : 2)) {
    if (status === "unverified") throw new UnverifiedRunnerAuth("RUNNER_AUTH_UNVERIFIED", 2)
    throw new EvalFailure(`RUNNER_AUTH_${status.toUpperCase()}`, 2)
  }
  throw new UnverifiedRunnerAuth("RUNNER_AUTH_CHECK_FAILED", 2)
}
