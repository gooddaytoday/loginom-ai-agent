import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { NodePath } from "@effect/platform-node"
import { Effect } from "effect"
import { serviceNetworkSnapshot } from "../service/service-identity"
import { getUserShell, loadShellEnv } from "../service/shell-env"

const preferApplicationEnvironment = Effect.fnUntraced(function* (restricted: boolean) {
  const shell = restricted || process.platform === "win32" ? null : getUserShell()
  const shellEnv = shell ? yield* loadShellEnv(shell) : null
  yield* Effect.sync(() => {
    if (!restricted && !shellEnv?.XDG_STATE_HOME) delete process.env.XDG_STATE_HOME
    Object.assign(process.env, {
      ...shellEnv,
      LOGINOM_AI_AGENT_EXPERIMENTAL_ICON_DISCOVERY: "true",
      LOGINOM_AI_AGENT_EXPERIMENTAL_FILEWATCHER: "true",
      LOGINOM_AI_AGENT_CLIENT: "desktop",
    })
  })
})

export function startupNetwork() {
  return Effect.runPromise(
    Effect.gen(function* () {
      const policy = yield* Effect.promise(MachinePolicy.read)
      const restricted = policy.kind === "invalid"
      yield* preferApplicationEnvironment(restricted)
      return yield* Effect.promise(() => serviceNetworkSnapshot(policy))
    }).pipe(Effect.provide(NodePath.layer)),
  )
}
