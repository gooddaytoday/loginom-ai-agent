import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';

export const chromiumSandbox = process.getuid?.() !== 0;

// Keep product launch options intact. At UID 0 only, add the flag at the
// disposable executable boundary after checking the product's actual arguments.
export async function productBrowserExecutable(browserPath, directory) {
  if (chromiumSandbox) return browserPath;
  await mkdir(directory, {recursive:true, mode:0o700});
  const launcher = join(directory, 'chromium-fixture');
  const executable = "'" + resolve(browserPath).replaceAll("'", "'\\''") + "'";
  await writeFile(launcher, [
    '#!/bin/sh',
    'for arg do',
    '  case "$arg" in',
    '    --no-sandbox|--no-sandbox=*) echo "Product launch disabled the Chromium sandbox" >&2; exit 1 ;;',
    '  esac',
    'done',
    'exec ' + executable + ' --no-sandbox "$@"',
    '',
  ].join('\n'), {mode:0o700});
  return launcher;
}
