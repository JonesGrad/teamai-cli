import { afterEach, expect, it, vi } from 'vitest';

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
