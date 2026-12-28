import { useParams } from "@solidjs/router"
import { createMemo } from "solid-js"
import { useLayout } from "@/context/layout"
import { SessionRouteKey, SessionStateKey } from "@/utils/server-scope"
import { serverIdentityKey } from "@/utils/server-health"
import { getTerminalHandoff, setTerminalHandoff } from "./handoff"
import { useSDK } from "@/context/sdk"
import { useServerSDK } from "@/context/server-sdk"
import { base64Encode } from "@opencode-ai/core/util/encode"

export const useSessionKey = () => {
  const params = useParams()
  const sdk = useSDK()
  const serverSDK = useServerSDK()
  const scope = createMemo(() => serverSDK().scope)
  const directory = createMemo(() => base64Encode(sdk().directory))
  const workspaceKey = createMemo(() => SessionStateKey.from(scope(), SessionRouteKey.fromRoute(directory())))
  const sessionKey = createMemo(() => SessionStateKey.from(scope(), SessionRouteKey.fromRoute(directory(), params.id)))
  const terminalHandoff = {
    get: () => getTerminalHandoff(workspaceKey(), serverIdentityKey(serverSDK().server)),
    set: (titles: string[]) => setTerminalHandoff(workspaceKey(), titles, serverIdentityKey(serverSDK().server)),
  }
  return { params, sessionKey, workspaceKey, terminalHandoff }
}

export const useSessionLayout = () => {
  const layout = useLayout()
  const keys = useSessionKey()
  return {
    ...keys,
    tabs: createMemo(() => layout.tabs(keys.sessionKey)),
    view: createMemo(() => layout.view(keys.sessionKey)),
  }
}
