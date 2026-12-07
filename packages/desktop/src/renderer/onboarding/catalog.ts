import { ClientError, isServiceUnavailableError } from "@opencode/client"

const RETRY_BUDGET_MS = 30_000

const RETRY_DELAY_MS = 1_000

/** Recheck only the catalog that timed out, with one budget starting at the first plugin timeout. */
export async function syncOnboardingCatalogs(
  catalogs: readonly (() => Promise<void>)[],
  onRetry: () => void,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const deadline = Promise.withResolvers<never>()
  const abort = () => deadline.reject(signal?.reason)
  signal?.addEventListener("abort", abort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  async function load(catalog: () => Promise<void>) {
    while (!stopped && !signal?.aborted) {
      try {
        await catalog()

        return
      } catch (error) {
        // A transport failure can only trigger recovery once the other catalogs have ruled out a terminal error.
        if (error instanceof ClientError && error.reason === "Transport") return error

        if (
          stopped ||
          signal?.aborted ||
          !isServiceUnavailableError(error) ||
          !("httpStatus" in error) ||
          error.httpStatus !== 503 ||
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
    const results = await Promise.race([Promise.all(catalogs.map(load)), deadline.promise])
    const transportFailure = results.find((result) => result !== undefined)

    if (transportFailure) throw transportFailure
  } finally {
    stopped = true
    clearTimeout(timer)
    signal?.removeEventListener("abort", abort)
  }
}
