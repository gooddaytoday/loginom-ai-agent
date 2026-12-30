// A terminal command that only looks into a data file. The skill tells the model to look with `loginom_file_profile`,
// which asks nothing; a weaker model opens the terminal all the same, and the person has to answer for every command.
// So the call comes back to the model instead. It is advice and no ban: the person may have asked for that very command,
// and the same one sent again goes on to the usual question.
const data = /\.(csv|tsv|txt|xls|xlsx|xlsm|lgd)\b/i

// Programs that read what they are given, where a command begins: moving, copying or listing a file is not looking into it.
const reader =
  /(?:^|[|;&(`\n]|\b(?:do|then|else|xargs|sudo|time)\s)\s*(?:[^\s|;&"'`]*[\\/])?(?:cat|head|tail|less|more|wc|nl|g?awk|sed|cut|sort|uniq|[ef]?grep|rg|iconv|od|xxd|hexdump|strings|jq|sqlite3|duckdb|csv[a-z]+|python[\d.]*|py|node|bun|deno|ruby|perl|php|rscript|type|gc|get-content|import-csv|select-string|findstr)(?:\.exe)?(?=\s|$)/i

// Where a command writes is not what it reads.
const written = /\d?>{1,2}\s*(?:"[^"]*"|'[^']*'|[^\s|;&]+)/g

export function readsDataFile(input: unknown) {
  if (typeof input !== "object" || input === null || !("command" in input) || typeof input.command !== "string") return
  const command = input.command.replace(written, " ")
  return reader.test(command) && data.test(command) ? input.command : undefined
}

export const dataCommandText =
  "Команда не запущена, пользователя о ней не спрашивали: файлы с данными смотрят без терминала. Вызови " +
  "loginom_file_profile с полным путём файла — колонки, типы и примеры значений; точное число строк даст " +
  "loginom_file_scan. Нет их среди инструментов — сначала включи skill loginom-automation. Повторы, суммы и связи " +
  "между файлами проверь узлами Loginom после загрузки. Обычный текст открой через read. Только если сам " +
  "пользователь просил выполнить эту команду, повтори её без изменений."

/** For clients: the product sent the call back by itself, so nobody refused anything and the run has not failed. */
export const dataCommandMetadata = { loginomDataCommand: true }
