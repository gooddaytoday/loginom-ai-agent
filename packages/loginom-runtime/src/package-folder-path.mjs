export const packageFolderPath = /^\/(?:user|common)(?:\/(?!\.{1,2}(?:\/|$))[^/\\\x00-\x1f\x7f]+)*$(?![\s\S])/u
export const packageStoragePath = /^(?:\/(?!\.{1,2}(?:\/|$))[^/\\\x00-\x1f\x7f]+)+$(?![\s\S])/u

export const maxPackageBytes = 16 * 1024 * 1024
