import { expect, test } from "bun:test"
import { watchDraftReview } from "./package-changes-model"

// D42 live A17 №3 and A18: the Beta page stayed hidden behind the agent's Loginom window, the draft check never started,
// and «Сохранить новой версией» stayed disabled with no message. A focus is the user's return even when window
// occlusion leaves document.hidden set, so it starts the check; a hidden page alone does not.
test("D42 the draft check starts on a visible page or on focus, even while occlusion keeps the page hidden", () => {
  let hidden = true
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden })
  try {
    let reads = 0
    const stop = watchDraftReview(() => reads++)
    expect(reads).toBe(0)
    document.dispatchEvent(new Event("visibilitychange"))
    expect(reads).toBe(0)
    window.dispatchEvent(new Event("focus"))
    expect(reads).toBe(1)
    hidden = false
    document.dispatchEvent(new Event("visibilitychange"))
    expect(reads).toBe(2)
    stop()
    window.dispatchEvent(new Event("focus"))
    expect(reads).toBe(2)
    const visible = watchDraftReview(() => reads++)
    expect(reads).toBe(3)
    visible()
  } finally {
    delete (document as { hidden?: boolean }).hidden
  }
})
