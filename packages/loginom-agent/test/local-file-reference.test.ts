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
})
