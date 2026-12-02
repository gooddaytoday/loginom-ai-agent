export type TextEdit = { start: number; end: number; replacement: string }
export type TrackedRedaction = {
  readonly value: string
  replace(pattern: string | RegExp, replacement: Exclude<Parameters<String["replaceAll"]>[1], string>, preserveEdges?: boolean): void
}

export function createRedactor(
  knownValues?: string[],
  options?: {
    logQueries?: boolean
    sanitizeNativeErrors?: boolean
    includeShortKnownValues?: boolean
    maskKnownNumbers?: boolean
    extraMask?: {
      edits(raw: string): Iterable<TextEdit>
      apply(text: TrackedRedaction, insideJSON: boolean): void
    }
  },
): {
  redact(value: unknown, options?: { omitWorkspaceUiText?: boolean; preserveJsonText?: boolean; preserveUnredacted?: boolean; sanitizeNativeErrors?: boolean }): unknown
  prime(value: unknown): void
  text(raw: string, preserveUnredacted?: boolean): string
  nativeText(raw: string): string
  nativeIntervals(raw: string): TextEdit[]
  maskKnownCases(raw: string, extra?: string[]): string
}
export function maskKnownValues(raw: string, variants: string[]): string
export function caseVariantEdits(raw: string, variants: Iterable<string>): Iterable<TextEdit>
export function createCaseByteMatcher(variants: Iterable<string>): (bytes: Buffer) => Iterable<Pick<TextEdit, "start" | "end">>
export function trackedRedaction(value: string): TrackedRedaction
