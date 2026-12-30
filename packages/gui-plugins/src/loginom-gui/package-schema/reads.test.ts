import { expect, test } from "bun:test"
import { askAgain, createReadQueue } from "./reads"

test("reads of one conversation never overlap, and a failed one does not stop the next", async () => {
  const queued = createReadQueue()
  const first = Promise.withResolvers<string>()
  const order: string[] = []

  const a = queued("session", () => {
    order.push("first starts")

    return first.promise
  })

  const b = queued("session", async () => {
    order.push("second starts")

    return "second"
  })

  await Bun.sleep(0)
  expect(order).toEqual(["first starts"])
  first.reject(new Error("busy"))
  await expect(a).rejects.toThrow("busy")
  expect(await b).toBe("second")
})

test("a read that got no answer is asked once more, an answered one is not", async () => {
  const answers = [undefined, "settings", "extra"]
  const read = async () => answers.shift()

  expect(await askAgain(read, (value) => value !== undefined, async () => true)).toBe("settings")
  expect(await askAgain(read, (value) => value !== undefined, async () => true)).toBe("extra")
  expect(await askAgain(async () => undefined, () => false, async () => false)).toBeUndefined()
})
