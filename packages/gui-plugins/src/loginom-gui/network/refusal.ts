import type { Network } from "@loginom-ai-agent/loginom-host/network-settings-rpc"

type Issue = NonNullable<Network["issue"]>

type Key =
  | "network.refused.administrator"
  | "network.refused.employee"
  | "network.policy.issue"
  | "network.policy.settings"
  | "network.refused.unreachable"
  | "network.mode.addresses.none"
  | `diagnostics.policyIssue.${Exclude<Issue["reason"], "settings">}`

type Translator<K = never> = { t: (key: Key | K, values?: Record<string, string>) => string }

type Input = {
  readonly address: string
  readonly network?: Network
  /** The administrator's list, when the refusal itself brought it. */
  readonly allowed?: readonly string[]
}

type Refusal = "addressNotAllowed" | "modelServerAddressNotAllowed" | "networkClosed"

const refusals: readonly string[] = ["addressNotAllowed", "modelServerAddressNotAllowed", "networkClosed"]

const isRefusal = (issue: string): issue is Refusal => refusals.includes(issue)

/** Why the whole network is closed although nobody asked for it: a file nobody can trust or read. */
export function brokenNetworkText(ctx: Translator, { file, reason }: Issue) {
  if (reason === "settings") return ctx.t("network.policy.settings", { file })

  return ctx.t("network.policy.issue", { reason: ctx.t(`diagnostics.policyIssue.${reason}`), file })
}

function refusalText(ctx: Translator, { address, network, allowed }: Input) {
  if (network?.issue) return brokenNetworkText(ctx, network.issue)

  // Only the server: a path or a query can carry a key.
  const server = URL.parse(address)?.origin ?? address

  if (!network?.managed && !allowed) return ctx.t("network.refused.employee", { address: server })
  const list = (allowed ?? network?.allowed ?? []).join(", ") || ctx.t("network.mode.addresses.none")

  return ctx.t("network.refused.administrator", { address: server, allowed: list })
}

/**
 * The words of a failed connection form, and the one place that says what the closed network has to do with it: it
 * refused the address, it let the address through and the server is silent, or its own file is broken.
 */
export function failureText<K extends string>(ctx: Translator<K>, issue: K | Refusal, input: Input) {
  if (isRefusal(issue)) return refusalText(ctx, input)

  if (input.network?.mode === "closed") {
    if (issue === "modelServerUnreachable" || issue === "loginUnavailable") return ctx.t("network.refused.unreachable")

    // The administrator decides about the stand, so another address of the company is no answer.
    if (issue === "publicStandClosed" && input.network.managed) return refusalText(ctx, input)
  }

  return ctx.t(issue)
}
