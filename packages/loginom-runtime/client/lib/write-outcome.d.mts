export function isReadCall(input: { name: string; arguments?: unknown; packageArtifact?: unknown }): boolean
export function needsCheckedCopy(input: Parameters<typeof isReadCall>[0]): boolean
