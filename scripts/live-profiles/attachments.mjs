export function verifyAttachments(message, migrated) {
  const expected = message.parts.filter((part) => part.type === "file")
  const files =
    migrated?.id === message.id && migrated.type === "user" && Array.isArray(migrated.files) ? migrated.files : []
  if (
    files.length !== expected.length ||
    expected.some((part, index) => {
      const file = files[index]
      return (
        file.source?.type !== "inline" ||
        file.uri !== undefined ||
        file.mention !== undefined ||
        file.name !== part.filename ||
        typeof file.data !== "string" ||
        typeof part.data !== "string" ||
        (part.mime && file.mime !== part.mime) ||
        !Buffer.from(file.data, "base64").equals(Buffer.from(part.data, "base64"))
      )
    })
  )
    throw new Error(`migrated attachments differ in message ${message.id}`)
  return files.length
}
