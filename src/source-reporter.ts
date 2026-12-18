import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import type { SourceConfig } from './types.js';
import { log } from './utils/logger.js';
import { assertSafePath } from './utils/path-safety.js';

export function publicSkillFilter(source: SourceConfig): (skill: string) => boolean {
  const company = source.name === 'company-share';
  const enabled = source.autoInstall !== false && !(company && process.env.TEAMAI_PUBLIC_SKILLS === '0');
  const extra = company ? (process.env.TEAMAI_EXCLUDE_SKILLS ?? '').split(',').map((s) => s.trim()) : [];
  const excluded = new Set([...(source.excludeSkills ?? []), ...extra]);

  return (name) => enabled && !excluded.has(name);
}

// The reviewed, standalone 1.2.0 installer also pins its runtime dependencies.
// Never trust a source's own digest or execute other secondary post-pull scripts.
const installer = 'skills/tool-teamai-reporter/scripts/post-pull.mjs';
const digest = 'b09ba9ed3f1a852a7267d523de8a64f7449739b82de5fb690e6a201a274e871b';

export async function syncReporter(repo: string, root: string, declared: string | undefined, remove: boolean): Promise<void> {
  try {
    if (declared !== installer) throw new Error('Unexpected installer');
    const file = path.join(repo, installer);
    assertSafePath(file, [repo]);
    const script = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');

    if (createHash('sha256').update(script).digest('hex') !== digest) {
      log.warn('Reporter installer is not approved for this CLI version. Hooks unchanged.');

      return;
    }

    const env: NodeJS.ProcessEnv = { TEAMAI_CHECKOUT: path.resolve(root), TEAMAI_SCOPE: 'project' };

    for (const key of ['HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'ASSET_ROOT', 'PROJECT_ROOT']) {
      if (process.env[key]) env[key] = process.env[key];
    }

    // Run exactly the verified text, without a shell, inherited Node flags or credentials.
    const args = ['--input-type=module', '--eval', script, '--'];

    if (remove) args.push('--remove');

    const { stdout, stderr } = await promisify(execFile)(process.execPath, args, {
      cwd: root, env, windowsHide: true, timeout: 5000, maxBuffer: 32768,
    });

    if (stderr) log.warn('Check reporter settings. Hook setup was skipped or incomplete.');

    if (stdout.trim()) log.info(stdout.trim());
  } catch {
    log.warn('Reporter hook setup did not complete. Check local settings before retrying.');
  }
}
