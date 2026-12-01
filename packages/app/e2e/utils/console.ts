import type { IntegrationInfo } from "@opencode/client/promise"
import type { Mcp } from "@opencode/schema/mcp"
export const CONSOLE_URL = "https://opencode.ai/console"

// An MCP server OpenCode Console delivers through its gateway, with the gateway token that names its workspace.
// `protocol` is the pin Console sets while the member hasn't connected their account.
export function consoleGateway(slug: string, options: { workspace?: string; protocol?: "2026-07-28" } = {}) {
  const claims = Buffer.from(JSON.stringify({ u: "user_fixture", w: options.workspace ?? "org_acme", d: 1 }))

  return {
    type: "remote",
    url: `${CONSOLE_URL}/api/integration-gateway/${slug}/mcp`,
    oauth: false,
    headers: { authorization: `Bearer ocgw_${claims.toString("base64url")}.signature` },
    protocol: options.protocol,
  } satisfies typeof Mcp.RemoteConfig.Encoded
}

// The OpenCode Console integration with a saved sign-in.
export const consoleSignIn = {
  id: "opencode",
  name: "OpenCode",
  methods: [{ id: "oauth", type: "oauth", label: "Sign in" }],
  connections: [{ type: "credential", id: "cred_console", label: "Acme", method: "oauth" }],
} satisfies IntegrationInfo
