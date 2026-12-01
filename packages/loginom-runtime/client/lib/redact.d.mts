export function createRedactor(
  knownValues?: string[],
  options?: { logQueries?: boolean; sanitizeNativeErrors?: boolean; includeShortKnownValues?: boolean },
): {
  redact(value: unknown, options?: { omitWorkspaceUiText?: boolean; preserveJsonText?: boolean; preserveUnredacted?: boolean }): unknown
  prime(value: unknown): void
  text(raw: string): string
  nativeText(raw: string): string
}
