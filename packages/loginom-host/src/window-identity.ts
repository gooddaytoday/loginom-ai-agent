import { Schema } from "effect"

const positive = Schema.Int.check(Schema.isGreaterThan(0))

export const WindowIdentity = Schema.Struct({ generation: positive, openedAt: positive })
export type WindowIdentity = typeof WindowIdentity.Type
