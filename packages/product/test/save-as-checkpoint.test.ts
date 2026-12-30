import { expect, test } from "bun:test"

// Series 09 B19 №3 and P07 №1: after editing its working copy the agent called package.save_as under the user's new
// name straight away; the copy still had unsaved changes, so the runtime refused with SAVE_REQUIRED and the agent needed
// a second save round. The workflow reference now says the in-place checkpoint comes first, then the copy by name.
test("the workflow reference saves the agent copy in place before saving it under the user's new name", async () => {
  const workflow = await Bun.file(new URL("../skills/loginom-automation/references/workflow.md", import.meta.url)).text()
  const copy = workflow.split("## Копия агента\n")[1]?.split("\n## ")[0] ?? ""
  expect(copy).toContain("`package.save_as` вызывай после этого `package.save_checkpoint`: копию с несохранёнными правками\nпод новым именем runtime не сохраняет.")
})
