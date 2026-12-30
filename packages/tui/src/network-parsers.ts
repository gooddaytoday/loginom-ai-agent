import { addDefaultParsers, destroyTreeSitterClient } from "@opentui/core"
import config from "./parsers-config"

/** «Закрытый контур» as the CLI sees it; the contour can close while the TUI is open. */
export type ContourSource = {
  readonly closed: () => boolean
  readonly onClose: (listener: () => void) => () => void
}

type Parsers = typeof config.parsers

// OpenTUI's worker downloads these grammars with a fetch of its own as soon as their language appears, so the contour
// must not hand it the addresses. OpenTUI's own grammars are files of the build: their languages stay highlighted, code
// of any other language stays plain text.
export function registerNetworkParsers(contour?: ContourSource, parsers: Parsers = config.parsers) {
  if (contour?.closed()) return
  addDefaultParsers(parsers)
  contour?.onClose(() => {
    // OpenTUI cannot forget a parser. One without files highlights nothing, and the worker with the addresses ends.
    addDefaultParsers(parsers.map((parser) => ({ filetype: parser.filetype, wasm: "", queries: { highlights: [] } })))
    void destroyTreeSitterClient().catch(() => undefined)
  })
}
