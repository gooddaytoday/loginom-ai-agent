import { Schema } from "effect"

export const WindowSnapshot = Schema.Struct({
  openedAt: Schema.Int.check(Schema.isGreaterThan(0)),
  state: Schema.Literals(["open", "minimized", "busy"]),
  package: Schema.NullOr(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      path: Schema.NullOr(Schema.String),
    }),
  ),
})
export type WindowSnapshot = typeof WindowSnapshot.Type

export const WindowList = Schema.Array(
  Schema.Struct({
    sessionID: Schema.NonEmptyString,
    generation: Schema.Int.check(Schema.isGreaterThan(0)),
    // The network closed while this window was open. It closes once its package is saved or let go.
    leaving: Schema.optionalKey(Schema.Literal(true)),
    ...WindowSnapshot.fields,
  }),
)

/** What the panel in a conversation's Loginom window says, ready to show. The window forgets the lock by itself. */
export const WindowPanel = Schema.Struct({
  state: Schema.Literals(["none", "work", "stopping", "stopped", "done", "ask", "fail"]),
  title: Schema.String,
  time: Schema.optionalKey(Schema.String),
  now: Schema.optionalKey(Schema.String),
  done: Schema.Array(Schema.String).check(Schema.isMaxLength(3)),
  note: Schema.optionalKey(Schema.String),
  button: Schema.optionalKey(Schema.String),
  close: Schema.optionalKey(Schema.String),
})
export type WindowPanel = typeof WindowPanel.Type

/**
 * A person's click in the window: end the turn or show the conversation, both from the panel. In the web service also a
 * link and a downloaded file, for the person's own browser.
 */
export const WindowPanelAction = Schema.Union([
  Schema.Literals(["stop", "chat"]),
  Schema.Struct({ link: Schema.String }),
  Schema.Struct({ file: Schema.Struct({ path: Schema.String, name: Schema.String }) }),
])
export type WindowPanelAction = typeof WindowPanelAction.Type
