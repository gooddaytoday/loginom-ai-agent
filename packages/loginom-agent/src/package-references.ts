import { referencesNotChecked } from "@loginom-ai-agent/loginom-host/package-references-contract"
import { Location, type Plugin } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import { ServiceHost } from "./host"
import { Definition } from "./package-references-contract"

export function registerPackageReferencesRpc(ctx: Pick<Plugin.Context, "location" | "rpc" | "session">) {
  return ctx.rpc.register(Definition, {
    references: ({ sessionID, sourcePath }) =>
      Effect.gen(function* () {
        const session = yield* ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))
        if (
          !session ||
          !Schema.is(Location.Ref)(session.location) ||
          session.location.directory !== ctx.location.directory ||
          session.location.workspaceID !== ctx.location.workspaceID ||
          session.projectID !== ctx.location.project.id
        )
          return referencesNotChecked("no_copy")
        return yield* Effect.promise(async (signal) => {
          try {
            const generation = await ServiceHost.packageFolders.generation()
            signal.throwIfAborted()
            if (!generation) return referencesNotChecked("not_connected")
            return await ServiceHost.readPackageReferences({ sessionID, sourcePath, generation }, signal)
          } catch (error) {
            signal.throwIfAborted()
            const disconnected =
              error instanceof Error &&
              [
                "LOGINOM_HOST_NOT_READY",
                "LOGINOM_CONFIG_REQUIRED",
                "LOGINOM_CONNECTION_NOT_READY",
                "LOGINOM_RECOVERY_REQUIRED",
              ].includes(error.message)
            return referencesNotChecked(disconnected ? "not_connected" : "unavailable")
          }
        })
      }),
  })
}
