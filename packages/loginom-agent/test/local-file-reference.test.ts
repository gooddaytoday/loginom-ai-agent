import { describe, expect, test } from "bun:test"
import { referenceText } from "../src/local-file"

// i1408 (13.12): the attachment reference sits in the user's message, so the model took its unconditional
// "sample before the full file" for the user's own condition and refused a 101-byte REST simulation JSON
// that file_profile reports as a whole document with no sample.
describe("attached data reference", () => {
  test("a whole-document format follows the profile's next_step instead of an unconditional sample cycle", () => {
    const text = referenceText("/data/carts.json")
    expect(text).toContain("carts.json. Use loginom_file_profile")
    expect(text).toContain("follow its next_step")
    expect(text).not.toMatch(/; then scan, sample/)
  })

  test("a table profile keeps the sample→full cycle", () => {
    const text = referenceText("/data/book.xlsx")
    expect(text).toMatch(/table profile[^.]*scan, sample and validate the scenario on the sample before delivering the full file/)
  })

  test("binary data still goes to admission and a CSV gets no reference", () => {
    expect(referenceText("/data/t.parquet")).toContain("t.parquet. Use loginom_file_admit")
    expect(referenceText("/data/t.csv")).toBeUndefined()
  })

  // Hunt p1a (27.12.2026): the text sent an attached package to loginom_file_admit, which refuses it and which a review
  // does not have, and the agent answered that it could not take attached files.
  test("an attached package goes to its check or to its opening, not to the admission of data", () => {
    const text = referenceText("/data/Отчёт.lgp")
    expect(text).toContain("Attached Loginom package: /data/Отчёт.lgp.")
    // Neither tool is offered before its skill, and every call with a local path makes one more copy.
    expect(text).toMatch(/activate package-review and call loginom_package_inspect[\s\S]*activate loginom-automation and call loginom_dock_prepare/)
    expect(text).toContain("Copy it once")
    expect(text).toMatch(/loginom_package_inspect with local_package_path[\s\S]*loginom_dock_prepare with intent open_package and local_package_path/)
    // Hunt p2a: nothing said how the data next to the package gets there, and its tools are not offered before prepare.
    expect(text).toMatch(/Data files[^.]*loginom_file_admit, then loginom_dock_artifact_deliver[^.]*after loginom_dock_prepare/)
    expect(text).not.toContain("Use loginom_file_admit")
  })
})
