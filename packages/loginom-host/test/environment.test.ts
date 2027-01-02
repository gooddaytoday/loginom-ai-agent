import { expect, test } from "bun:test"
import { runtimeEnvironment } from "../src/supervisor"

test("runtime forwards the fixed acceptance viewport to its own browser launcher", () => {
  expect(runtimeEnvironment({ LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT: "1920x945" }, "linux").LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT).toBe("1920x945")
})

test("runtime inherits proxy routes and Linux system settings without provider credentials", () => {
  const env = runtimeEnvironment(
    {
      HTTP_PROXY: "http://127.0.0.1:10808",
      HTTPS_PROXY: "http://127.0.0.1:10808",
      NO_PROXY: "localhost,.internal",
      NODE_USE_ENV_PROXY: "1",
      NODE_EXTRA_CA_CERTS: "/test/private-ca.pem",
      NODE_USE_SYSTEM_CA: "1",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      XDG_CONFIG_HOME: "/test/config",
      OPENAI_API_KEY: "private-key",
      LOGINOM_AI_AGENT_SERVER_PASSWORD: "private-password",
    },
    "linux",
  )
  expect(env.HTTP_PROXY).toBe("http://127.0.0.1:10808")
  expect(env.HTTPS_PROXY).toBe(env.HTTP_PROXY)
  expect(env.NO_PROXY).toBe("localhost,.internal")
  expect(env.NODE_USE_ENV_PROXY).toBe("1")
  expect(env.NODE_EXTRA_CA_CERTS).toBe("/test/private-ca.pem")
  expect(env.NODE_USE_SYSTEM_CA).toBe("1")
  expect(env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1000/bus")
  expect(env.XDG_CONFIG_HOME).toBe("/test/config")
  expect(env.OPENAI_API_KEY).toBeUndefined()
  expect(env.LOGINOM_AI_AGENT_SERVER_PASSWORD).toBeUndefined()
  expect(
    runtimeEnvironment({ DBUS_SESSION_BUS_ADDRESS: "private-linux-bus" }, "darwin").DBUS_SESSION_BUS_ADDRESS,
  ).toBeUndefined()
})

test("Windows environment keeps mixed-case OS/proxy keys with one canonical spelling", () => {
  const env = runtimeEnvironment(
    {
      SystemRoot: "C:\\Windows",
      SystemDrive: "C:",
      UserProfile: "C:\\Users\\fixture",
      ProgramData: "C:\\ProgramData",
      AppData: "C:\\Users\\fixture\\AppData\\Roaming",
      LocalAppData: "C:\\Users\\fixture\\AppData\\Local",
      Temp: "C:\\Temp",
      https_proxy: "http://proxy.test:8080",
      HTTPS_PROXY: "http://preferred.test:8080",
      node_extra_ca_certs: "C:\\certs\\test.pem",
      OpenAI_Api_Key: "must-not-inherit",
      Path: "untrusted-tools",
      DISPLAY: ":0",
    },
    "win32",
  )
  expect(env).toEqual({
    SYSTEMROOT: "C:\\Windows",
    SYSTEMDRIVE: "C:",
    USERPROFILE: "C:\\Users\\fixture",
    PROGRAMDATA: "C:\\ProgramData",
    APPDATA: "C:\\Users\\fixture\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\fixture\\AppData\\Local",
    TEMP: "C:\\Temp",
    HTTPS_PROXY: "http://preferred.test:8080",
    NODE_EXTRA_CA_CERTS: "C:\\certs\\test.pem",
  })
  expect(runtimeEnvironment({ SystemRoot: "mixed", SYSTEMROOT: "exact" }, "linux")).toEqual({ SYSTEMROOT: "exact" })
})

test("REST secret references only inherit exact allowlisted names", () => {
  const values = {
    LOGINOM_REST_SECRET_DEMO_2: "synthetic",
    LOGINOM_REST_SECRETS_DIR: "/fixtures",
    loginom_rest_secret_mixed: "win-fixture",
    Loginom_Rest_Secrets_Dir: "/alternate",
    "LOGINOM_REST_SECRET_A-B": "excluded",
    LOGINOM_REST_SECRET_: "excluded",
    LOGINOM_REST_SECRETS_DIR_OTHER: "excluded",
    LOGINOM_OTHER_SECRET: "excluded",
    OPENAI_API_KEY: "excluded",
  }
  const exact = { LOGINOM_REST_SECRET_DEMO_2: "synthetic", LOGINOM_REST_SECRETS_DIR: "/fixtures" }
  expect(runtimeEnvironment(values, "linux")).toEqual(exact)
  expect(runtimeEnvironment(values, "darwin")).toEqual(exact)
  expect(runtimeEnvironment(values, "win32")).toEqual({ ...exact, LOGINOM_REST_SECRET_MIXED: "win-fixture" })
})

test("Warehouse secret references only inherit exact allowlisted names", () => {
  const values = {
    LOGINOM_DW_SECRET_DEMO_2: "synthetic",
    LOGINOM_DW_SECRETS_DIR: "/fixtures",
    loginom_dw_secret_mixed: "win-fixture",
    Loginom_Dw_Secrets_Dir: "/alternate",
    "LOGINOM_DW_SECRET_A-B": "excluded",
    LOGINOM_DW_SECRET_: "excluded",
    LOGINOM_DW_SECRETS_DIR_OTHER: "excluded",
    LOGINOM_OTHER_SECRET: "excluded",
  }
  const exact = { LOGINOM_DW_SECRET_DEMO_2: "synthetic", LOGINOM_DW_SECRETS_DIR: "/fixtures" }
  expect(runtimeEnvironment(values, "linux")).toEqual(exact)
  expect(runtimeEnvironment(values, "darwin")).toEqual(exact)
  expect(runtimeEnvironment(values, "win32")).toEqual({ ...exact, LOGINOM_DW_SECRET_MIXED: "win-fixture" })
})

test("MySQL secret references only inherit exact allowlisted names", () => {
  const values = {
    LOGINOM_MYSQL_SECRET_DEMO_2: "synthetic",
    LOGINOM_MYSQL_SECRETS_DIR: "/fixtures",
    loginom_mysql_secret_mixed: "win-fixture",
    Loginom_Mysql_Secrets_Dir: "/alternate",
    "LOGINOM_MYSQL_SECRET_A-B": "excluded",
    LOGINOM_MYSQL_SECRET_: "excluded",
    LOGINOM_MYSQL_SECRETS_DIR_OTHER: "excluded",
    LOGINOM_OTHER_SECRET: "excluded",
  }
  const exact = { LOGINOM_MYSQL_SECRET_DEMO_2: "synthetic", LOGINOM_MYSQL_SECRETS_DIR: "/fixtures" }
  expect(runtimeEnvironment(values, "linux")).toEqual(exact)
  expect(runtimeEnvironment(values, "darwin")).toEqual(exact)
  expect(runtimeEnvironment(values, "win32")).toEqual({ ...exact, LOGINOM_MYSQL_SECRET_MIXED: "win-fixture" })
})

test("Oracle secret references only inherit exact allowlisted names", () => {
  const values = {
    LOGINOM_ORACLE_SECRET_DEMO_2: "synthetic",
    LOGINOM_ORACLE_SECRETS_DIR: "/fixtures",
    loginom_oracle_secret_mixed: "win-fixture",
    Loginom_Oracle_Secrets_Dir: "/alternate",
    LOGINOM_ORACLE_SECRET_EMPTY: "",
    LOGINOM_ORACLE_SECRET_: "excluded",
    "LOGINOM_ORACLE_SECRET_A-B": "excluded",
    "LOGINOM_ORACLE_SECRET_Aß": "excluded",
    LOGINOM_ORACLE_SECRETS_DIR_OTHER: "excluded",
    LOGINOM_OTHER_SECRET: "excluded",
    OPENAI_API_KEY: "excluded",
  }
  const exact = { LOGINOM_ORACLE_SECRET_DEMO_2: "synthetic", LOGINOM_ORACLE_SECRETS_DIR: "/fixtures" }
  expect(runtimeEnvironment(values, "linux")).toEqual(exact)
  expect(runtimeEnvironment(values, "darwin")).toEqual(exact)
  expect(runtimeEnvironment(values, "win32")).toEqual({ ...exact, LOGINOM_ORACLE_SECRET_MIXED: "win-fixture" })
  expect(runtimeEnvironment({ LOGINOM_ORACLE_SECRETS_DIR: "" }, "linux")).toEqual({})
  expect(runtimeEnvironment({ LOGINOM_ORACLE_SECRETS_DIR: "" }, "darwin")).toEqual({})
  expect(runtimeEnvironment({ LOGINOM_ORACLE_SECRETS_DIR: "" }, "win32")).toEqual({})
})

test("Kafka password and key password references inherit only allowlisted names", () => {
  const values = {
    LOGINOM_KAFKA_SECRET_PASSWORD_2: "synthetic-password-fixture",
    LOGINOM_KAFKA_SECRET_KEY_PASSWORD: "synthetic-key-fixture",
    loginom_kafka_secret_mixed: "win-fixture",
    LOGINOM_KAFKA_SECRET_MIXED: "win-preferred-fixture",
    loginom_kafka_secret_windows: "win-only-fixture",
    LOGINOM_KAFKA_SECRET_EMPTY: "",
    LOGINOM_KAFKA_SECRETS_DIR: "/fixtures",
    LOGINOM_KAFKA_SECRET_: "excluded",
    "LOGINOM_KAFKA_SECRET_A-B": "excluded",
    "LOGINOM_KAFKA_SECRET_Aß": "excluded",
    "LOGINOM_KAFKA_SECRET_A\n": "excluded",
    XLOGINOM_KAFKA_SECRET_A: "excluded",
    LOGINOM_KAFKA_OTHER_SECRET: "excluded",
    OPENAI_API_KEY: "excluded",
  }
  const exact = {
    LOGINOM_KAFKA_SECRET_PASSWORD_2: "synthetic-password-fixture",
    LOGINOM_KAFKA_SECRET_KEY_PASSWORD: "synthetic-key-fixture",
    LOGINOM_KAFKA_SECRET_MIXED: "win-preferred-fixture",
  }
  expect(runtimeEnvironment(values, "linux")).toEqual(exact)
  expect(runtimeEnvironment(values, "darwin")).toEqual(exact)
  expect(runtimeEnvironment(values, "win32")).toEqual({ ...exact, LOGINOM_KAFKA_SECRET_WINDOWS: "win-only-fixture" })
})
