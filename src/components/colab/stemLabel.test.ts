import { stemParts, STEM_TAIL } from './stemLabel';

describe('showing a stem without hiding what distinguishes it', () => {
  it('keeps the trailing characters out of the truncatable part', () => {
    const { head, tail } = stemParts('C2_0_0_0_BF_LED_matrix_full_BC');
    expect(tail).toHaveLength(STEM_TAIL);
    expect(head + tail).toBe('C2_0_0_0_BF_LED_matrix_full_BC');
    expect(tail).toContain('_BC');
  });

  it('puts the difference in the tail for stems that differ only at the end', () => {
    // The real case: three wells from the same plate, differing in two
    // characters. If the differing characters land in the head, the fix does
    // nothing, so this asserts where they land and not merely that a split
    // happened.
    const stems = [
      'C2_0_0_0_BF_LED_matrix_full_BC',
      'C2_0_0_0_BF_LED_matrix_full_BL',
      'C2_0_0_0_BF_LED_matrix_full_BR',
    ];
    const parts = stems.map((s) => stemParts(s));
    expect(new Set(parts.map((p) => p.head)).size).toBe(1);
    expect(new Set(parts.map((p) => p.tail)).size).toBe(3);
  });

  it('never loses or reorders a character', () => {
    for (const s of ['', 'a', 'short', 'exactlyten', 'a-much-longer-stem-name-here']) {
      const { head, tail } = stemParts(s);
      expect(head + tail).toBe(s);
    }
  });

  it('does not split a stem that already fits', () => {
    // Splitting a short stem would give it an empty head, and the row's
    // layout would differ from its neighbours for no benefit.
    expect(stemParts('short')).toEqual({ head: 'short', tail: '' });
    expect(stemParts('exactlyten')).toEqual({ head: 'exactlyten', tail: '' });
    // One character longer and it does split, so the case above is the
    // boundary and not "this never splits".
    expect(stemParts('exactlytenx').tail).toBe('xactlytenx');
  });

  it('survives a tail length that makes no sense', () => {
    expect(stemParts('abcdef', 0)).toEqual({ head: 'abcdef', tail: '' });
    expect(stemParts('abcdef', -4)).toEqual({ head: 'abcdef', tail: '' });
    expect(stemParts('abcdef', 2.7)).toEqual({ head: 'abcd', tail: 'ef' });
  });

  it('survives a missing stem', () => {
    expect(stemParts(undefined as unknown as string)).toEqual({ head: '', tail: '' });
  });
});
