import { expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { keychainAccount, openKeychain, sealKeychain } from "../src/connection/keychain-envelope"

test("Keychain envelope encrypts UTF-8 secrets with fresh nonces and profile binding", () => {
  const key = randomBytes(32)
  const profile = "a".repeat(64)
  const value = { apiKey: "test-key-ключ", password: "пароль\nwith spaces" }
  const first = sealKeychain(value, key, profile)
  expect(first.protection).toBe("keychain")
  expect(first).not.toEqual(sealKeychain(value, key, profile))
  expect(first.payload).not.toContain(value.apiKey)
  expect(openKeychain(first, key, profile)).toEqual(value)
  expect(() => openKeychain(first, randomBytes(32), profile)).toThrow("LOGINOM_CREDENTIAL_FORMAT_INVALID")
  expect(() => openKeychain(first, key, "b".repeat(64))).toThrow("LOGINOM_CREDENTIAL_FORMAT_INVALID")
  for (const field of ["nonce", "tag", "ciphertext"]) {
    const payload = JSON.parse(first.payload)
    const bytes = Buffer.from(payload[field], "base64")
    bytes[0] ^= 1
    payload[field] = bytes.toString("base64")
    expect(() => openKeychain({ ...first, payload: JSON.stringify(payload) }, key, profile)).toThrow(
      "LOGINOM_CREDENTIAL_FORMAT_INVALID",
    )
  }
  expect(() => openKeychain({ ...first, protection: "plaintext" }, key, profile)).toThrow(
    "LOGINOM_CREDENTIAL_FORMAT_INVALID",
  )
  expect(() => openKeychain({ ...first, payload: "invalid-json" }, key, profile)).toThrow(
    "LOGINOM_CREDENTIAL_FORMAT_INVALID",
  )
  expect(() => sealKeychain(value, Buffer.alloc(16), profile)).toThrow("LOGINOM_CREDENTIAL_FORMAT_INVALID")
})

test("Keychain envelope binds an explicit keyAccount into AAD and rejects tampering", () => {
  const key = randomBytes(32)
  const profile = "a".repeat(64)
  const keyAccount = "c".repeat(64)
  const value = { apiKey: "rotated-key", password: "rotated-password" }
  const sealed = sealKeychain(value, key, profile, "keychain", keyAccount)
  expect(keychainAccount(sealed)).toBe(keyAccount)
  expect(openKeychain(sealed, key, profile)).toEqual(value)
  expect(() => openKeychain(sealed, key, "b".repeat(64))).toThrow("LOGINOM_CREDENTIAL_FORMAT_INVALID")

  const payload = JSON.parse(sealed.payload)
  expect(() =>
    openKeychain({ ...sealed, payload: JSON.stringify({ ...payload, keyAccount: "d".repeat(64) }) }, key, profile),
  ).toThrow("LOGINOM_CREDENTIAL_FORMAT_INVALID")
  const { keyAccount: _dropped, ...withoutAccount } = payload
  expect(() => openKeychain({ ...sealed, payload: JSON.stringify(withoutAccount) }, key, profile)).toThrow(
    "LOGINOM_CREDENTIAL_FORMAT_INVALID",
  )
})
