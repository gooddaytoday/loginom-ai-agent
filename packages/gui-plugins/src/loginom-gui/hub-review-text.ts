export function visibleText(text: string) {
  return text.replace(
    /\[(?=\[U\+)|(?![ \t\n])[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Zl}\p{Zp}\p{Zs}]/gu,
    (char) => `[[U+${char.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}]]`,
  )
}
