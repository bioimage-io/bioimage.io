import { LABEL_PALETTE, colorForLabel, toAnnotationLabels } from './datasetLabels';

/**
 * The defect these cover, stated so a later reader knows what to keep:
 *
 * the annotation page used to stamp a hardcoded `label: "cell"` and the colour
 * `#0084ff` onto every feature in every dataset, because the store's labels
 * were three demo values with no setter and the only caller of
 * `setActiveLabel` was a panel nothing mounted. The mapping below is what makes
 * the page's label state the DATASET's.
 */

describe('colorForLabel', () => {
  it('gives the same name the same colour every time', () => {
    // The point of deriving from the name rather than the list position: two
    // annotators must see the same colour for the same label, and the list
    // order comes from a directory listing.
    const a = colorForLabel('mitochondria');
    const b = colorForLabel('mitochondria');
    expect(a).toBe(b);
    expect(LABEL_PALETTE).toContain(a as any);
  });

  it('does not collapse a realistic label set onto one colour', () => {
    // Not "all distinct": with eight entries a collision is expected and the
    // name is always rendered beside the swatch. What would be a defect is a
    // hash that ignores most of its input and returns one colour for
    // everything, which is the failure a single-name test cannot see.
    const names = ['cells', 'nucleus', 'mitochondria', 'membrane', 'golgi', 'er'];
    const distinct = new Set(names.map(colorForLabel));
    expect(distinct.size).toBeGreaterThan(1);
  });

  it('is stable for names that differ only at the end', () => {
    // Plate scans differ by a suffix, so a hash that stopped early would hand
    // a whole plate one colour.
    expect(colorForLabel('C2_BF_BL')).not.toBe(undefined);
    const suffixed = new Set(['_BL', '_BR', '_TL', '_TR'].map((s) => colorForLabel(`C2_BF${s}`)));
    expect(suffixed.size).toBeGreaterThan(1);
  });

  it('handles an empty name without throwing', () => {
    expect(LABEL_PALETTE).toContain(colorForLabel('') as any);
  });
});

describe('toAnnotationLabels', () => {
  it('maps the dataset labels and marks the session one active', () => {
    const { labels, active } = toAnnotationLabels(
      [
        { name: 'mitochondria', description: 'Outline each mitochondrion.' },
        { name: 'nucleus', description: '' },
      ] as any,
      'nucleus',
    );

    expect(labels.map((l) => l.id)).toEqual(['mitochondria', 'nucleus']);
    expect(active?.id).toBe('nucleus');
    // The id is the broker's label NAME, because that is what the save path
    // keys the directory on and what a feature should carry.
    expect(active?.name).toBe('nucleus');
    expect(labels[0].guide).toBe('Outline each mitochondrion.');
    expect(labels[1].guide).toBe('');
  });

  it('includes the session label even when discovery did not return it', () => {
    // The URL is what the save path keys on. A set that does not contain the
    // thing the user is annotating would be a lie about their own session.
    const { labels, active } = toAnnotationLabels([{ name: 'cells', description: '' }] as any, 'mitochondria');
    expect(labels.map((l) => l.id)).toEqual(['cells', 'mitochondria']);
    expect(active?.id).toBe('mitochondria');
  });

  it('returns a null active when the page was opened without a label', () => {
    // Null, NOT the first of the set. Picking one would stamp a name the user
    // never chose onto everything they draw, which is the original defect.
    const { labels, active } = toAnnotationLabels([{ name: 'cells', description: '' }] as any, undefined);
    expect(labels.map((l) => l.id)).toEqual(['cells']);
    expect(active).toBeNull();
  });

  it('survives an empty, null or malformed listing', () => {
    expect(toAnnotationLabels(null, 'cells').labels.map((l) => l.id)).toEqual(['cells']);
    expect(toAnnotationLabels(undefined, 'cells').active?.id).toBe('cells');
    expect(toAnnotationLabels([], null)).toEqual({ labels: [], active: null });
    // A listing entry with no usable name is dropped rather than rendered as a
    // blank row with a colour.
    expect(toAnnotationLabels([{ name: '  ', description: 'x' }] as any, null).labels).toEqual([]);
  });

  it('de-duplicates a repeated name, keeping the first entry', () => {
    const { labels } = toAnnotationLabels(
      [
        { name: 'cells', description: 'the real one' },
        { name: 'cells', description: 'a duplicate directory' },
      ] as any,
      'cells',
    );
    expect(labels).toHaveLength(1);
    expect(labels[0].guide).toBe('the real one');
  });

  it('trims the names and guides it is given', () => {
    const { labels, active } = toAnnotationLabels(
      [{ name: ' cells ', description: '  mind the gap  ' }] as any,
      'cells',
    );
    expect(labels[0].id).toBe('cells');
    expect(labels[0].guide).toBe('mind the gap');
    // And the trimmed name still matches the session label, rather than
    // appending a second near-identical entry.
    expect(labels).toHaveLength(1);
    expect(active?.id).toBe('cells');
  });
});

describe('an empty guide is kept apart from an unknown one', () => {
  /**
   * `discoverLabels` returns `description: ''` for a label that genuinely has
   * no description AND for one whose metadata.json could not be read. Only the
   * first of those lets the UI tell the user that no guidance exists, so the
   * mapping has to carry which one it was. A review caught the page stating
   * the first when it was really the second, which for a screening-link
   * annotator on a non-public dataset is the only path there is.
   */
  it('calls a read description loaded, even when it is empty', () => {
    const { active } = toAnnotationLabels([{ name: 'cells', description: '' }] as any, 'cells');
    expect(active?.guide).toBe('');
    expect(active?.guideState).toBe('loaded');
  });

  it('calls a description that could not be read unavailable', () => {
    const { active } = toAnnotationLabels(
      [{ name: 'cells', description: '', descriptionUnavailable: true }] as any,
      'cells',
    );
    expect(active?.guide).toBe('');
    // The whole point: same empty guide as the case above, different claim.
    expect(active?.guideState).toBe('unavailable');
  });

  it('calls the URL-only label LOADING, because nothing has been read yet', () => {
    // The first synchronous pass, before discovery answers. Saying "nobody has
    // written one" here would be a statement about a file never opened, and
    // saying it "could not be loaded" is a statement about a read still in
    // flight. A live run caught the second one.
    const { active } = toAnnotationLabels(null, 'cells');
    expect(active?.guideState).toBe('loading');
  });

  it('calls a session label missing from a real listing unavailable', () => {
    // Discovery ANSWERED and this label was not in it, so there is no source
    // for a guide. That is different from the loading case above, where
    // discovery had not answered at all.
    const { labels } = toAnnotationLabels(
      [{ name: 'nucleus', description: 'the other one' }] as any,
      'cells',
    );
    const cells = labels.find((l) => l.id === 'cells');
    const nucleus = labels.find((l) => l.id === 'nucleus');
    expect(cells?.guideState).toBe('unavailable');
    // Control: the label that WAS listed is loaded, so the assertion above is
    // about this label and not about the mapping giving up on everything.
    expect(nucleus?.guideState).toBe('loaded');
  });

  it('tells an empty listing apart from no listing', () => {
    // `[]` means discovery ran and found nothing; `null` means it has not run.
    expect(toAnnotationLabels([], 'cells').active?.guideState).toBe('unavailable');
    expect(toAnnotationLabels(null, 'cells').active?.guideState).toBe('loading');
  });
});
