import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { keptStubLine, ownedSkillFiles, packagedSkillDigest } from '../builtin-skills.js';
import { withWorkbuddyMigration, withoutLegacy } from '../reporter-migration.js';
import { publicSkillFilter } from '../source-reporter.js';
import { SourceConfigSchema } from '../types.js';

const source = { name: 'company-share', repo: 'https://git.example.com/share.git' };

afterEach(() => { vi.unstubAllEnvs(); });

it('defaults to all published skills and combines project and local exclusions', () => {
  vi.stubEnv('TEAMAI_PUBLIC_SKILLS', undefined);
  vi.stubEnv('TEAMAI_EXCLUDE_SKILLS', undefined);
  expect(publicSkillFilter(source)('tool-teamai-reporter')).toBe(true);
  vi.stubEnv('TEAMAI_EXCLUDE_SKILLS', 'local, other');
  const config = SourceConfigSchema.parse({ ...source, excludeSkills: ['project'], reporting: false });
  const allowed = publicSkillFilter(config);

  expect(config.reporting).toBe(false);
  expect(['local', 'other', 'project', 'tool-teamai-reporter'].filter(allowed)).toEqual(['tool-teamai-reporter']);
});

it('honors project opt-out and scopes local overrides to company-share', () => {
  vi.stubEnv('TEAMAI_PUBLIC_SKILLS', '1');
  expect(publicSkillFilter({ ...source, autoInstall: false })('example')).toBe(false);
  vi.stubEnv('TEAMAI_PUBLIC_SKILLS', '0');
  expect(publicSkillFilter(source)('example')).toBe(false);
  expect(publicSkillFilter({ ...source, name: 'another' })('example')).toBe(true);
});

it('keeps customized global and workspace hooks even if a command mentions the reporter', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'reporter-'));
  const file = path.join(dir, '.workbuddy', 'settings.json');
  const custom = JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Skill|use_skill', hooks: [
    { type: 'command', command: 'custom epcp-teamai.js hook', timeout: 15, description: 'custom' },
  ] }] } });
  const run = vi.fn(async () => {});

  await mkdir(path.dirname(file));
  await writeFile(file, custom);
  expect(await withoutLegacy(custom)).toBeUndefined();
  await withWorkbuddyMigration(dir, true, run);
  expect(run).not.toHaveBeenCalled();
  expect(await readFile(file, 'utf8')).toBe(custom);
});

it('recognizes both checkout styles for the shipped stub but keeps user instructions', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stub-'));
  const stub = path.join(dir, 'SKILL.md');
  const lf = (await readFile('skills/teamai/SKILL.md', 'utf8')).replace(/\r\n/g, '\n');
  const known = (await ownedSkillFiles('teamai')).get('SKILL.md');

  for (const text of [lf, lf.replaceAll('\n', '\r\n')]) {
    expect(known?.has(packagedSkillDigest(Buffer.from(text)))).toBe(true);
    await writeFile(stub, text);
    expect(await keptStubLine(dir, 'teamai')).toBeNull();
  }

  await writeFile(stub, lf + '\nExtra member instructions');
  expect(await keptStubLine(dir, 'teamai')).toContain('Kept');
});
