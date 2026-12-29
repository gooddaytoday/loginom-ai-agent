import { expect, test } from "bun:test"

// Live 28.12: an optional run for the numbers "before" waited for a request above it for five minutes, and the whole
// fix was lost with it: 0 of 2. The skill gives such a run two minutes, stops it and goes on with the edits. The run after an
// edit is its check, and a heavy package takes its minutes honestly: it has the whole time of a step, ten minutes.
test("the refactor skill stops a run that does not end and goes on with the edits", async () => {
  const skill = await Bun.file(new URL("../skills/workflow-refactor/SKILL.md", import.meta.url)).text()
  const step = (number: number) => skill.split(new RegExp(`^${number}\\. `, "m"))[1]!.split(new RegExp(`^${number + 1}\\. `, "m"))[0]!
  expect(step(3)).toMatch(/прошли две минуты[^.]*`loginom_dock_node_stop`[^.]*правь дальше/)
  expect(step(3)).toContain("`totalsMissing`")
  expect(step(4)).toMatch(/жди до десяти минут/)
  expect(step(4)).toMatch(/Только потом останови[^.]*`unchecked`/)
  expect(step(4)).not.toMatch(/две минуты/)
  expect(step(8)).toMatch(/выполни её ради них[^.]*две минуты из шага 3/)
  expect(new TextEncoder().encode(skill).length).toBeLessThanOrEqual(40000)
})
