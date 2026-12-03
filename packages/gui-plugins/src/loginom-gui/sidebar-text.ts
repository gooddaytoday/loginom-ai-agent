export function fileCountKey(locale: string, count: number) {
  const language = new Intl.Locale(locale).language === "ru" ? "ru" : "en"

  switch (new Intl.PluralRules(language).select(count)) {
    case "one":
      return "deleteFilesOne"
    case "few":
      return "deleteFilesFew"
    default:
      return "deleteFilesOther"
  }
}
