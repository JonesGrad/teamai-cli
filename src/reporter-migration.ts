import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { log } from './utils/logger.js';
import { assertSafePath } from './utils/path-safety.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const legacyDescription = 'a7fbfa3da44d73ba112dad28f85b0949d71c7677d0a56afa7a9449161065f7fd';
const legacyEntry = '231149785fdf052975abade172896e3e3e88c89c86809b1c6ee1afc17b64bd8a';

const hookSchema = z.object({
  type: z.string(), command: z.string().optional(), timeout: z.number().optional(), description: z.string().optional(),
}).passthrough();

const groupSchema = z.object({ matcher: z.string().optional(), hooks: z.array(hookSchema) }).passthrough();
const schema = z.object({ hooks: z.object({ PostToolUse: z.array(groupSchema).optional() }).passthrough().optional() }).passthrough();

const parse = (raw: string) => schema.parse(JSON.parse(raw.replace(/^\uFEFF/, '')));

async function settings(file: string, base: string): Promise<string> {
  assertSafePath(file, [base]);

  const stat = await lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;

    return null;
  });

  if (!stat) return '';

  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe settings');

  return readFile(file, 'utf8');
}

async function replace(file: string, before: string, after: string): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp';

  await writeFile(temp, after, { flag: 'wx', mode: 0o600 });

  try {
    if (await settings(file, os.homedir()) !== before) throw new Error('Settings changed');
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export async function withoutLegacy(raw: string): Promise<string | undefined> {
  const obj = parse(raw);
  const groups = obj.hooks?.PostToolUse ?? [];

  for (const group of groups) {
    if (group.matcher !== 'Skill|use_skill' || Object.keys(group).length !== 2 || group.hooks.length !== 1) continue;

    const hook = group.hooks[0];

    if (Object.keys(hook).length !== 4 || hook.type !== 'command' || hook.timeout !== 15
      || sha(hook.description ?? '') !== legacyDescription) continue;

    const match = /^"([^"\r\n]+)" "([^"\r\n]+)" hook$/.exec(hook.command ?? '');

    if (!match || !path.isAbsolute(match[1]) || !path.isAbsolute(match[2])
      || !match[2].endsWith(path.sep + path.join('tool-teamai-reporter', 'scripts', 'bin', 'epcp-teamai.js'))) continue;

    if (process.platform === 'win32' && !/^[a-z]:\\/i.test(match[2])) continue;

    if (!(await lstat(match[2])).isFile() || sha((await readFile(match[2], 'utf8')).replace(/\r\n/g, '\n')) !== legacyEntry) continue;

    groups.splice(groups.indexOf(group), 1);
    const next = JSON.stringify(obj, null, 2) + '\n';

    return next.includes('epcp-teamai') ? undefined : next;
  }

  return undefined;
}

function managed(raw: string, root: string): boolean {
  const expected = new Set(['de9580759fe11b73a066', '00f215df503d2a370ff2', '9ed4ffede28b08a58eb5', 'b8aea0f12e2cb609b2ee', '9274b4ed09cc3cee8b7f', 'e0963f9949c4a3cbc14e', 'f54a68744e465a69bea0', '6a9e3c51283dc3ed168f']);
  const runtimeRoot = path.join(os.homedir(), '.epcp-teamai', 'runtime');
  const skills = path.join(root, '.workbuddy', 'skills');
  const same = (a: string, b: string) => path.relative(a, b) === '';
  // Match the workspace reporter structurally, ignoring which Node binary installed it.
  const known = (command: string | undefined): boolean => {
    const m = /^"([^"\r\n]+)" "([^"\r\n]+)" workbuddy auto "([^"\r\n]+)"$/.exec(command ?? '');
    if (!m || !path.isAbsolute(m[1]) || !path.isAbsolute(m[2]) || !path.isAbsolute(m[3])) return false;
    if (path.basename(m[2]) !== 'auto.mjs') return false;
    if (!same(path.dirname(path.dirname(m[2])), runtimeRoot)) return false;
    if (!expected.has(path.basename(path.dirname(m[2])))) return false;
    return same(m[3], skills);
  };

  const groups = parse(raw).hooks?.PostToolUse ?? [];

  const matches = groups.filter((g) => g.matcher === 'Skill|use_skill' && g.hooks.length === 1
    && g.hooks[0].type === 'command' && known(g.hooks[0].command)
    && g.hooks[0].timeout === 4 && g.hooks[0].description === '[epcp-teamai] workspace reporter'
    && Object.keys(g.hooks[0]).length === 4 && Object.keys(g).length === 2);

  return matches.length === 1 && !JSON.stringify(parse(raw)).replace(JSON.stringify(matches[0]), '').includes('epcp-teamai');
}

export async function withWorkbuddyMigration(root: string, migrate: boolean, install: () => Promise<void>): Promise<void> {
  const home = os.homedir();
  const file = path.join(home, '.workbuddy', 'settings.json');
  const local = path.join(root, '.workbuddy', 'settings.json');
  const raw = await settings(local, root);

  if (raw && /epcp-teamai/i.test(raw) && !managed(raw, root)) {
    log.warn('Custom WorkBuddy workspace reporter detected. Settings preserved. Review .workbuddy/settings.json.');

    return;
  }

  if (!migrate || raw.includes('epcp-teamai')) return install();

  const original = await settings(file, home);

  if (!original.includes('epcp-teamai')) return install();

  const next = await withoutLegacy(original).catch(() => undefined);

  if (!next) {
    log.warn('WorkBuddy user reporter is customized or unverified. Kept user settings; review the PostToolUse hook.');

    return install();
  }

  const backup = path.join(home, '.epcp-teamai', 'backups', 'workbuddy-' + randomUUID() + '.json');

  assertSafePath(backup, [home]);
  await mkdir(path.dirname(backup), { recursive: true, mode: 0o700 });
  await writeFile(backup, original, { mode: 0o600, flag: 'wx' });
  log.info('WorkBuddy user settings backup: ' + backup);
  await replace(file, original, next);

  try {
    await install();

    if (!managed(await settings(local, root), root)) throw new Error('Missing workspace hook');
    log.info('WorkBuddy reporter migrated from user to workspace. Pull in other workspaces too.');
  } catch {
    try {
      await replace(file, next, original);
      log.warn('WorkBuddy migration failed. Previous user settings restored.');
    } catch {
      log.warn('WorkBuddy settings changed during migration. Review the backup before retrying.');
    }
  }
}
