import { compareVersions, latestVersion } from './versionOrder';

it('orders versions by their numbers, not as text', () => {
  expect(compareVersions('0.0.9', '0.1.0')).toBeLessThan(0);
  expect(compareVersions('1.10', '1.9')).toBeGreaterThan(0);
  expect(compareVersions('2', '1.9.9')).toBeGreaterThan(0);
});

it('takes different ways to write one version for the same', () => {
  expect(compareVersions(1.2, '1.2')).toBe(0);
  expect(compareVersions('1.0', '1.0.0')).toBe(0);
});

it('does not guess', () => {
  expect(compareVersions('v1', '1')).toBeNull();
  expect(compareVersions(undefined, '1')).toBeNull();
  expect(compareVersions('1.0-beta', '1.0')).toBeNull();
});

it('finds the latest, also when it is not the last one published', () => {
  expect(latestVersion(['v0', '1.3', '1.2', null])).toBe('1.3');
  expect(latestVersion(['v0', undefined])).toBeNull();
});
