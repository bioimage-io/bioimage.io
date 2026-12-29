import {
  publishDecision, PublishInput,
} from './publishDecision';

/** The published model: version 1.0.0, and the user has changed nothing about the version. */
const UNCHANGED: PublishInput = {
  publishedVersion: '1.0.0',
  draftVersion: '1.0.0',
  weightChanged: false,
  existingVersions: ['1.0.0'],
};

describe('publishDecision', () => {
  // Version unchanged, no weight change: applies the edits in place, and IT IS CONFIRMED.
  //
  // THIS ASSERTION IS INVERTED FROM WHAT IT SAID BEFORE, and the reason is written here rather
  // than left in the history. It used to require the absence of a dialog, on the reasoning that a
  // confirmation on every publish trains the user to click through it. It is
  // needed: under the hold-until-Publish design this is the single irreversible
  // step for the whole edit, and the page offers no undo once it has run.
  it('publishes in place, and asks first', () => {
    const decision = publishDecision(UNCHANGED);
    expect(decision.action).toBe('publish-in-place');
    expect(decision.needsConfirmation).toBe(true);
    expect(decision.title).not.toBe('');
    expect(decision.confirmLabel).toBe('Publish');
    // No version guidance on this path: the user did not raise the version and is not being
    // asked to, so the when-to-create-a-new-version advice would be noise.
    expect(decision.showRecommendations).toBe(false);
  });

  // Version bumped, no weight change: the new-version dialog WITH the recommendations.
  it('asks before a new version, and carries the recommendations', () => {
    const decision = publishDecision({ ...UNCHANGED, draftVersion: '1.0.1' });
    expect(decision.action).toBe('new-version');
    expect(decision.needsConfirmation).toBe(true);
    expect(decision.showRecommendations).toBe(true);
    expect(decision.title).toMatch(/new model version/i);
    expect(decision.body).toContain('1.0.1');
    expect(decision.confirmLabel).toBe('Publish version 1.0.1');
    expect(decision.body).toBe('Version 1.0.1 is published as a new version. Version 1.0.0 stays as it is.');
    expect(decision.isBlocked).toBe(false);
  });

  it('says so when the version goes down, and still lets it be published', () => {
    const lower = publishDecision({ ...UNCHANGED, publishedVersion: '0.1.0', draftVersion: '0.0.9', existingVersions: ['v0'] });
    expect(lower.caution).toMatch(/0\.0\.9 is LOWER than version 0\.1\.0/);
    expect(lower.confirmLabel).toBe('Publish version 0.0.9');
  });

  it('compares with every version the model has, not only with the last one', () => {
    const decision = publishDecision({ ...UNCHANGED, publishedVersion: '1.2', draftVersion: '1.2.5', existingVersions: ['1.3', '1.2'] });
    expect(decision.caution).toMatch(/LOWER than version 1\.3/);
  });

  it('says so when it cannot tell, and nothing when the version is a later one', () => {
    expect(publishDecision({ ...UNCHANGED, draftVersion: '2-beta' }).caution).toMatch(/cannot be compared/);
    expect(publishDecision({ ...UNCHANGED, draftVersion: '1.0' }).caution).toMatch(/written in another way/);
    expect(publishDecision({ ...UNCHANGED, draftVersion: '1.0.1' }).caution).toBeNull();
  });

  // Weight changed AND version bumped: the dialog WITHOUT the recommendations, because the
  // strongest reason for a new version is already met and advice would be noise.
  it('asks before a new version and drops the recommendations', () => {
    const decision = publishDecision({
      ...UNCHANGED, draftVersion: '2.0.0', weightChanged: true,
    });
    expect(decision.action).toBe('new-version');
    expect(decision.needsConfirmation).toBe(true);
    expect(decision.showRecommendations).toBe(false);
    expect(decision.body).toBe('Version 2.0.0 is published as a new version. Version 1.0.0 stays as it is.');
    expect(decision.caution).toBeNull();
    expect(decision.confirmLabel).toBe('Publish version 2.0.0');
  });

  // Weight changed, version NOT raised: the same dialog, which cannot go on and says what to do.
  it('blocks the publish of new weights and recommends the next major version', () => {
    const decision = publishDecision({ ...UNCHANGED, weightChanged: true });
    expect(decision.action).toBe('refuse-until-bumped');
    expect(decision.isBlocked).toBe(true);
    expect(decision.caution).toBe('The weights have changed, so this model needs a higher version number. '
      + 'We recommend a new major version, for example 2.0.0.');
    expect(decision.title).toBe(publishDecision(UNCHANGED).title);
    expect(decision.showRecommendations).toBe(false);
  });

  it('gives an example after every version the model has', () => {
    const decision = publishDecision({ publishedVersion: '0.1.0', draftVersion: '0.1.0', weightChanged: true, existingVersions: ['0.1.0', '1.2.0'] });
    expect(decision.caution).toMatch(/for example 2\.0\.0\.$/);
  });

  it('gives no example when the version is not a plain number', () => {
    const decision = publishDecision({ publishedVersion: 'v1', draftVersion: 'v1', weightChanged: true });
    expect(decision.isBlocked).toBe(true);
    expect(decision.caution).toMatch(/We recommend a new major version\.$/);
  });

  it.each(['1.0.1', '1.1.0', '2.0.0'])('takes every higher version for new weights: %s', (draftVersion) => {
    const decision = publishDecision({ ...UNCHANGED, draftVersion, weightChanged: true });
    expect([decision.action, decision.isBlocked, decision.caution]).toEqual(['new-version', false, null]);
  });
});

describe('what counts as a changed version', () => {
  // THE TRAP THIS CLOSES. A descriptor with no version field, or one the caller could not read,
  // would otherwise read as "changed" and create a new version on every publish of a model that
  // never had one.
  it('treats a missing draft version as unchanged', () => {
    expect(publishDecision({ ...UNCHANGED, draftVersion: null }).action)
      .toBe('publish-in-place');
    expect(publishDecision({ ...UNCHANGED, draftVersion: '' }).action)
      .toBe('publish-in-place');
    expect(publishDecision({ ...UNCHANGED, draftVersion: '   ' }).action)
      .toBe('publish-in-place');
  });

  it('ignores surrounding whitespace rather than reading it as a change', () => {
    expect(publishDecision({ ...UNCHANGED, draftVersion: ' 1.0.0 ' }).action)
      .toBe('publish-in-place');
  });

  it('counts a first version on a model that had none as a change', () => {
    const decision = publishDecision({
      publishedVersion: null, draftVersion: '1.0.0', weightChanged: false,
    });
    expect(decision.action).toBe('new-version');
    expect(decision.body).toBe('Version 1.0.0 is published as a new version.');
  });

  it('counts a version going DOWN as a change, because it is still not the published one', () => {
    expect(publishDecision({ ...UNCHANGED, draftVersion: '0.9.0' }).action).toBe('new-version');
  });
});

describe('the punctuation rule', () => {
  it('carries no em dash, en dash or semicolon anywhere it speaks', () => {
    const inputs: PublishInput[] = [
      UNCHANGED,
      { ...UNCHANGED, draftVersion: '1.0.1' },
      { ...UNCHANGED, draftVersion: '2.0.0', weightChanged: true },
      { ...UNCHANGED, weightChanged: true },
      { publishedVersion: 'v1', draftVersion: 'v1', weightChanged: true },
      { publishedVersion: null, draftVersion: '1.0.0', weightChanged: false },
      { ...UNCHANGED, draftVersion: '0.9' },
      { ...UNCHANGED, draftVersion: '1.0' },
      { ...UNCHANGED, draftVersion: 'v2' },
    ];
    inputs.forEach(input => {
      const decision = publishDecision(input);
      [decision.title, decision.body, decision.caution ?? '', decision.confirmLabel ?? ''].forEach(text => {
        expect(text).not.toMatch(/[—–;]/);
      });
    });
  });
});
