import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { withWorkbuddyMigration } from './reporter-migration.js';
import { withFileLock } from './update.js';
import os from 'node:os';
import { existsSync } from 'node:fs';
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

// Each reviewed installer pins its own runtime dependencies.
// Never trust a source's own digest or execute other secondary post-pull scripts.
const installer = 'skills/tool-teamai-reporter/scripts/post-pull.mjs';

const approved = new Set([
  'b09ba9ed3f1a852a7267d523de8a64f7449739b82de5fb690e6a201a274e871b', // 1.2.0
  '14d8628629f540c18698b26c138e7166440ec33d3a47e495b7af366c96ef606d', // 1.3.0
  'eb972f77259c62a672ac1761144d5340f67f39ac637a069a573a9f3c63f0c8a0', // 1.4.0
  '87884e77a6d96f4482843b6c432f975e03c0e765a53873a1d326e7a41dea284f', // 1.4.1
  '0a7dc630885edbcc29c49797c1192370614f1418ba58873496a1ee362a137fca', // 1.4.2
  '7a84bbebda479818ce3b3192065efc2a1964c6e6775787c7e362ee6d6ce519c1', // 1.4.3
  '204c8c515a0dbe22c61ab24045ce81a73582558ff690d4f8cabcc14d757e6f4d', // 1.5.0
  '1a3bdac1700ee15a2283a3faec0abdb660765c5a2fb23337c08c719a14630cf3', // 1.5.1
]);

export async function syncReporter(repo: string, root: string, declared: string | undefined, remove: boolean, manual: boolean): Promise<void> {
  try {
    if (declared !== installer) {
      log.warn('No approved reporter entry declared in the source. Hooks unchanged.');

      return;
    }

    const file = path.join(repo, installer);
    assertSafePath(file, [repo]);
    const script = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');

    if (!approved.has(createHash('sha256').update(script).digest('hex'))) {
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

    const run = async () => {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, args, {
        cwd: root, env, windowsHide: true, timeout: 5000, maxBuffer: 32768,
      });

      for (const line of stderr.trim().split(/\r?\n/).filter(Boolean)) log.warn(line);

      if (stdout.trim()) log.info(stdout.trim());
      else if (!stderr && manual) log.info('Reporter settings unchanged.');
    };

    if (!existsSync(path.join(root, '.workbuddy', 'skills', 'tool-teamai-reporter', 'SKILL.md'))) return await run();

    const lock = path.join(os.homedir(), '.teamai', 'workbuddy-reporter.lock');

    const result = await withFileLock(lock, { attempts: 1, delayMs: 0 }, async () =>
      withWorkbuddyMigration(await realpath(root), manual && !remove, run));

    if (!result.held) log.warn('Reporter setup already in progress. Retry pull after it finishes.');
  } catch {
    log.warn('Reporter hook setup did not complete. Check local settings before retrying.');
  }
}
