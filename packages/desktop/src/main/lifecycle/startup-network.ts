import { NodePath } from "@effect/platform-node"
import { Effect } from "effect"
import { serviceNetworkSnapshot } from "../service/service-identity"
import { getUserShell, loadShellEnv } from "../service/shell-env"

const preferApplicationEnvironment = Effect.gen(function* () {
  const shell = process.platform === "win32" ? null : getUserShell()
  const shellEnv = shell ? yield* loadShellEnv(shell) : null
  yield* Effect.sync(() => {
    if (!shellEnv?.XDG_STATE_HOME) delete process.env.XDG_STATE_HOME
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
    preferApplicationEnvironment.pipe(
      Effect.andThen(Effect.promise(serviceNetworkSnapshot)),
      Effect.provide(NodePath.layer),
    ),
  )
}
