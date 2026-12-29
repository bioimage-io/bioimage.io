import { formatLastUpdated, lastUpdatedMoved } from './lastUpdated';

// A fixed instant, so the assertions below are about the function and not about today.
// 2026-12-15T09:30:00Z, as epoch SECONDS, which is the unit Hypha records.
const DEC_15_2026 = Math.floor(Date.UTC(2026, 11, 15, 9, 30, 0) / 1000);

describe('formatLastUpdated', () => {
  it('formats a real timestamp, read as seconds', () => {
    const out = formatLastUpdated(DEC_15_2026);
    expect(out).not.toBeNull();
    // Not asserting the exact string, because the runner's time zone decides the day and the
    // hour. Asserting the parts that no time zone can move: the year, and that a time is there.
    expect(out).toContain('2026');
    expect(out).toMatch(/\d{2}:\d{2}/);
  });

  it('names the month in words, so a day and a month cannot be read the wrong way round', () => {
    const out = formatLastUpdated(DEC_15_2026) ?? '';
    expect(out).toMatch(/December|November/); // November only if the runner is far enough west
    expect(out).not.toMatch(/^\d+\/\d+\/\d+/);
  });

  it('returns null for a missing field rather than a date in 1970', () => {
    expect(formatLastUpdated(null)).toBeNull();
    expect(formatLastUpdated(undefined)).toBeNull();
  });

  it('returns null for zero, which is what an unset numeric field reads as', () => {
    expect(formatLastUpdated(0)).toBeNull();
    expect(formatLastUpdated(-1)).toBeNull();
  });

  it('returns null for a value that is not a finite number', () => {
    expect(formatLastUpdated(Number.NaN)).toBeNull();
    expect(formatLastUpdated(Number.POSITIVE_INFINITY)).toBeNull();
    // The field is typed as a number, and an API can still hand back a string.
    expect(formatLastUpdated('1765790000' as unknown as number)).toBeNull();
  });

  it('refuses a millisecond value, which would otherwise format as a year in the 2200s', () => {
    const asMilliseconds = DEC_15_2026 * 1000;
    // The control: read as seconds this really does land far in the future, so the guard is
    // rejecting something that would have been rendered, not something already impossible.
    expect(new Date(asMilliseconds * 1000).getUTCFullYear()).toBeGreaterThan(2200);
    expect(formatLastUpdated(asMilliseconds)).toBeNull();
  });

  it('accepts a timestamp just below the far-future guard', () => {
    expect(formatLastUpdated(9_999_999_999)).not.toBeNull();
    expect(formatLastUpdated(10_000_000_000)).toBeNull();
  });
});

describe('lastUpdatedMoved', () => {
  it('reports a move when the record is newer than it was', () => {
    expect(lastUpdatedMoved(DEC_15_2026, DEC_15_2026 + 1)).toBe(true);
  });

  it('reports no move when the two are equal', () => {
    expect(lastUpdatedMoved(DEC_15_2026, DEC_15_2026)).toBe(false);
  });

  it('reports no move when the record went backwards', () => {
    expect(lastUpdatedMoved(DEC_15_2026, DEC_15_2026 - 60)).toBe(false);
  });

  it('reports no move when either side is missing, rather than guessing', () => {
    expect(lastUpdatedMoved(null, DEC_15_2026)).toBe(false);
    expect(lastUpdatedMoved(DEC_15_2026, null)).toBe(false);
    expect(lastUpdatedMoved(undefined, undefined)).toBe(false);
    expect(lastUpdatedMoved(Number.NaN, DEC_15_2026)).toBe(false);
  });
});
