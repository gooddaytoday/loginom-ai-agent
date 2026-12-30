import { expect, test } from "bun:test"
import { readsDataFile } from "../src/data-commands"

const reads = (command: string) => readsDataFile({ command }) !== undefined

test("a command that looks into a data file is recognized", () => {
  // The four of the conversation that brought the rule, 26.12.2026, with other paths.
  expect(reads('cd "/data/Проект" && head -n 5 "/data/Данные/customers.csv" && echo "==="')).toBe(true)
  expect(reads('cd "/data/Проект" && wc -l "/data/a.csv" "/data/b.csv" && ls -lh "/data/a.csv"')).toBe(true)
  expect(reads('cat "/data/customers.csv"')).toBe(true)
  expect(reads("cd /tmp && python3 - <<'PY'\nimport csv\nrows = list(csv.reader(open('/data/payments.csv')))\nPY\n")).toBe(true)

  expect(reads("for f in *.csv; do head -3 $f; done")).toBe(true)
  expect(reads("find . -name '*.xlsx' | xargs strings")).toBe(true)
  expect(reads("/usr/bin/awk -F';' '{s+=$3} END {print s}' sales.TSV")).toBe(true)
  expect(reads('Get-Content "C:\\Данные\\sales.csv" -TotalCount 5')).toBe(true)
})

test("other commands go on to the usual question", () => {
  for (const command of [
    "ls -lh /data/customers.csv",
    'mv "/data/head office.csv" /data/office.csv',
    "cp a.csv b.csv && rm a.csv",
    "cat README.md",
    "python3 build.py",
    "git log --oneline | head -5",
    "echo 'a;b' > sample.csv",
    "node export.js > result.csv",
    "cat notes.csvx",
  ])
    expect([command, reads(command)]).toEqual([command, false])
  expect(readsDataFile({})).toBeUndefined()
  expect(readsDataFile("cat a.csv")).toBeUndefined()
})
