import { expect, test } from "bun:test"
import { fileCountKey } from "./sidebar-text"
import ru from "./i18n/ru"

test("inflects Russian file counts in the deletion checkbox", () => {
  const endings = [
    [0, "файлов"],
    [1, "файл"],
    [2, "файла"],
    [11, "файлов"],
    [21, "файл"],
  ] satisfies [number, string][]

  for (const [count, ending] of endings) {
    expect(ru[fileCountKey("ru-RU", count)].replace("{{count}}", String(count))).toEndWith(`(${count} ${ending})`)
  }
})
