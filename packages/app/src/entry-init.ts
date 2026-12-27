import { authFromToken } from "@/utils/server"

type SentryIntegration = { name: string }

type SentryInitOptions<T extends SentryIntegration = SentryIntegration> = {
  dsn: string
  environment: string
  release: string
  initialScope: {
    tags: {
      platform: "web"
    }
  }
  integrations: (integrations: T[]) => T[]
}

export function consumeStartupAuthToken(
  loc: Pick<Location, "pathname" | "search" | "hash">,
  hist: Pick<History, "replaceState">,
) {
  const params = new URLSearchParams(loc.search)
  if (!params.has("auth_token")) return
  const auth = authFromToken(params.get("auth_token"))
  params.delete("auth_token")
  hist.replaceState(null, "", loc.pathname + (params.size ? `?${params}` : "") + loc.hash)
  return auth
}

export function filterWebSentryIntegrations<T extends SentryIntegration>(integrations: T[], channel: string | undefined) {
  return integrations.filter((i) => i.name !== "Breadcrumbs" && !(channel === "prod" && i.name === "GlobalHandlers"))
}

export function initWebEntryAuthAndSentry<T extends SentryIntegration>(input: {
  location: Pick<Location, "pathname" | "search" | "hash">
  history: Pick<History, "replaceState">
  dsn: string | undefined
  channel: string | undefined
  environment: string
  release: string
  initSentry: (options: SentryInitOptions<T>) => void
}) {
  const auth = consumeStartupAuthToken(input.location, input.history)
  if (input.dsn) {
    input.initSentry({
      dsn: input.dsn,
      environment: input.environment,
      release: input.release,
      initialScope: {
        tags: {
          platform: "web",
        },
      },
      integrations: (integrations) => filterWebSentryIntegrations(integrations, input.channel),
    })
  }
  return auth
}
