export function createRedactor(knownValues?: string[], options?: { logQueries?: boolean }): {
  redact(value: unknown, options?: { preserveJsonText?: boolean; preserveUnredacted?: boolean }): unknown
  prime(value: unknown): void
  text(raw: string): string
}
