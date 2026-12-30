export function isReadCall(input: { name: string; arguments?: unknown; packageArtifact?: unknown }): boolean
export function executedReadVerdict(reply: unknown, operationId: string | undefined): "applied" | "not_applied" | "released" | undefined
