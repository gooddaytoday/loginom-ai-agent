export function createRedactor(knownValues?: string[]): {
  redact(value: unknown, options?: { preserveJsonText?: boolean }): unknown
  prime(value: unknown): void
  snapshot(): (value: unknown, options?: { preserveJsonText?: boolean }) => unknown
  text(raw: string): string
}
