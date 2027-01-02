import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { studioObjectSchema } from './shared-browser.mjs';

const secretRef = { oneOf: [
  studioObjectSchema({ env: { type: 'string', pattern: '^LOGINOM_ORACLE_SECRET_[A-Z0-9_]+$' } }),
  studioObjectSchema({ file: { type: 'string', minLength: 1 } }),
] };
export const oraclePromptAuthSchema = studioObjectSchema({
  action: { const: 'submit' },
  login: { type: 'string', maxLength: 5000, pattern: String.raw`^(?=.*\S)[^\x00-\x1f\x7f-\x9f]+$` },
  password_ref: secretRef,
}, ['action', 'password_ref']);

const passwords = new WeakMap();

// Keep the resolved value outside both the receipt and the retained browser task.
export function prepareOraclePromptAuth(prepared) {
  const { prompt_auth, ...parameters } = prepared.parameters;
  if (prompt_auth) passwords.set(prepared.browserTask.parameters, readSecret(prompt_auth.password_ref));
  return { ...prepared, parameters };
}

export function primeOraclePromptAuth({ browserTask }, _workspace, redactor) {
  const secret = passwords.get(browserTask.parameters);
  if (secret) redactor?.prime?.({ secret });
}

export function discardOraclePromptAuth({ browserTask }) {
  passwords.delete(browserTask.parameters);
}

export function takeOraclePromptAuth(task) {
  const { prompt_auth, ...parameters } = task.parameters;
  if (!prompt_auth) return { task };
  const password = passwords.get(task.parameters);
  passwords.delete(task.parameters);
  if (!password) throw secretError();
  return { task: { ...task, parameters: { ...parameters, prompt_auth: { login: prompt_auth.login } } }, password };
}

const secretError = () => Object.assign(Error('ORACLE_SECRET_REF_UNAVAILABLE'), { code: 'ORACLE_SECRET_REF_UNAVAILABLE' });
const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function openLinuxSecret(root, parts, leaf) {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let dir = openSync(root, flags);
  try {
    for (const part of parts) {
      const parent = dir;
      dir = undefined;
      try { dir = openSync(`/proc/self/fd/${parent}/${part}`, flags); }
      finally { closeSync(parent); }
    }
    return openSync(`/proc/self/fd/${dir}/${leaf}`, openFlags);
  } finally {
    if (dir !== undefined) closeSync(dir);
  }
}

function readSecret(ref) {
  try {
    let value;
    if (ref.env) {
      value = process.env[ref.env];
    } else {
      const dir = process.env.LOGINOM_ORACLE_SECRETS_DIR;
      const parts = ref.file.split('/');
      if (!dir || !isAbsolute(dir) || !lstatSync(dir).isDirectory() || /[\\:\p{Cc}]/u.test(ref.file) ||
          parts.some(part => !part || part === '.' || part === '..' || (process.platform === 'win32' && /[. ]$/.test(part)))) {
        throw Error();
      }
      const leaf = parts.pop();
      let fd, before, path, root;
      try {
        if (process.platform === 'linux') {
          fd = openLinuxSecret(dir, parts, leaf);
        } else {
          root = realpathSync(dir);
          let parent = root;
          for (const part of parts) {
            parent = join(parent, part);
            if (!lstatSync(parent).isDirectory()) throw Error();
          }
          path = join(parent, leaf);
          before = lstatSync(path);
          if (!before.isFile() || relative(root, realpathSync(path)) !== relative(root, path)) throw Error();
          fd = openSync(path, openFlags);
        }
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 4096 ||
            (before && (stat.dev !== before.dev || stat.ino !== before.ino ||
              relative(root, realpathSync(path)) !== relative(root, path)))) throw Error();
        const bytes = Buffer.alloc(4097);
        let count = 0;
        while (count < bytes.length) {
          const n = readSync(fd, bytes, count, bytes.length - count);
          if (!n) break;
          count += n;
        }
        if (count > 4096) throw Error();
        value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count));
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    if (!value || /[\0\r\n\x1b]/u.test(value) || Buffer.byteLength(value) > 4096) throw Error();
    return value;
  } catch {
    throw secretError();
  }
}
