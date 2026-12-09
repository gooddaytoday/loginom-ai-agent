import type { PackageVariable } from "./var-05"
export function readPackageVariablePage(name: string | null): PackageVariable[] | null
export function bindPackageVariables(
  options: { account: string; path: string | null; seed?: PackageVariable[] },
  readPage: typeof readPackageVariablePage,
): Promise<{ version: string | null; before: PackageVariable[]; finish(): Promise<{ rows: PackageVariable[] | null; saved: boolean; saveRequested: boolean }> }>
