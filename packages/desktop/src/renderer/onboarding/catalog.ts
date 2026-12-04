import { isServiceUnavailableError } from "@opencode/client"

const RETRY_BUDGET_MS = 30_000

const RETRY_DELAY_MS = 1_000

/** Recheck only the catalog that timed out, with one budget starting at the first plugin timeout. */
export async function syncOnboardingCatalogs(catalogs: readonly (() => Promise<void>)[], onRetry: () => void) {
  const deadline = Promise.withResolvers<never>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  async function load(catalog: () => Promise<void>) {
    while (!stopped) {
      try {
        await catalog()

        return
      } catch (error) {
        // The client decodes the API's 503 ServiceUnavailableError and preserves its fields.
        if (
          stopped ||
          !isServiceUnavailableError(error) ||
          (error.service !== "plugin" && error.message !== "Location plugins did not finish activating")
        )
          throw error

        if (timer === undefined) {
          timer = setTimeout(() => deadline.reject(error), RETRY_BUDGET_MS)
          onRetry()
        }

        await new Promise<void>((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
      }
    }
  }

  try {
    await Promise.race([Promise.all(catalogs.map(load)), deadline.promise])
  } finally {
    stopped = true
    clearTimeout(timer)
  }
}
