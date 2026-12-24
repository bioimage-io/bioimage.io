import fs from 'fs';
import path from 'path';

/**
 * That the tool panels are withheld for a visitor who cannot READ the dataset,
 * and NOT for one who merely had an action refused.
 *
 * The distinction is load-bearing and it is easy to lose. `permissionDenied`
 * is set from three places on the annotate page: the initial dataset-index
 * read, a refused image load, and a refused SAVE. While the panels were only
 * DIMMED on that flag, conflating the three cost nothing. Once they are
 * withheld, it costs a real user their toolbar:
 *
 *   saving on a PUBLIC dataset always requires a login, by design. So an
 *   anonymous visitor who annotates a public image and presses Save sets
 *   `permissionDenied` on a dataset they can read perfectly well. Gating the
 *   panels on that flag takes the whole toolbar and action panel away from
 *   them, mid-task, behind a card that says the dataset is private, until the
 *   12-second recheck poll clears it.
 *
 * That was found in review of the withholding change, before it landed. The
 * fix is a second flag that only the INDEX read sets, and this file is what
 * stops the gate drifting back onto the shared one.
 *
 * There are therefore TWO things to hold, and a later review had to measure
 * the second because the first version of this file only checked the first:
 * the panels are WITHHELD when the index read was refused, and they are still
 * DIMMED, via `disabled`, on the other two `permissionDenied` states. Narrowing
 * the gate without keeping the prop renders them bright and `aria-disabled=false`
 * under the access card, which is worse than what the page did before.
 *
 * Asserted as SOURCE TEXT, like `imageLoadBannerWiring.test.ts` beside it and
 * for the same stated reason: `AnnotatePage.tsx` is a 2,500-line component
 * behind a Hypha server, a kernel, a router and a store, so a harness that
 * mounts it is a piece of work in its own right. What this cannot tell you is
 * that the panels render. What it CAN tell you is which flag the gate reads,
 * and that the flag means what its name says, which is the thing that went
 * wrong. The rendering half is covered live, in a real browser against a real
 * refusal, by the anonymous-session spec, and since then on the mounted page in
 * `AnnotatePage.logout.test.tsx`.
 */

const PAGE = fs.readFileSync(
  path.join(__dirname, '../../pages/AnnotatePage.tsx'),
  'utf8',
);

/** The dataset-index read's catch, from its classify line to the end of the effect. */
function indexCatch(source: string): string {
  const start = source.indexOf("const refused = isPermissionRefusal(message)");
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('return () => { cancelled = true; };', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('the tool panels are gated on the dataset READ, not on any refusal', () => {
  it('the gate reads withheld: the index read was refused, or somebody logged out', () => {
    // The literal gate, immediately before the layout that holds every box. If someone
    // widens this back to `permissionDenied` the save-path regression returns.
    expect(PAGE).toMatch(/\{!withheld && \(\s*<AnnotateLayout\s+tools=\{\(\s*<ToolBar/);
    // And what it is made of. A logout withholds everything but a public
    // dataset, without waiting for the read to be refused.
    expect(PAGE).toMatch(/const withheld = indexRefused \|\| \(loggedOut && !openToAll\);/);
  });

  it('and NOT permissionDenied', () => {
    // Stated separately so the failure says which half broke. A gate reading
    // the shared flag is the defect this file exists for.
    expect(PAGE).not.toMatch(/\{!permissionDenied && \(\s*<AnnotateLayout/);
  });

  it('indexRefused is raised in exactly one place', () => {
    // More than one, and the flag stops meaning "the index read was refused"
    // and starts meaning whatever the new caller meant.
    const raises = PAGE.match(/setIndexRefused\(true\)/g) ?? [];
    expect(raises).toHaveLength(1);
  });

  it('and that place is the dataset-index catch', () => {
    // The uniqueness check above is satisfied by a single raise ANYWHERE, so
    // this pins where. Without it, moving the raise into the save path would
    // keep both tests above green and restore the regression exactly.
    expect(indexCatch(PAGE)).toMatch(/setIndexRefused\(true\)/);
  });

  it('the save path does NOT raise it', () => {
    // The case from the review, named directly. The save path still sets
    // `permissionDenied`, which is right: the save really was refused and the
    // card and its poll belong there. It must not take the tools away.
    const saveCatch = PAGE.slice(PAGE.indexOf("console.error('[AnnotatePage] Save failed:'"));
    expect(saveCatch).toMatch(/setPermissionDenied\(true\)/);
    expect(saveCatch).not.toMatch(/setIndexRefused\(true\)/);
  });

  it('every panel still takes disabled from permissionDenied', () => {
    // The other half of the distinction, and the half a review had to measure
    // because this file did not. Narrowing the GATE to `withheld` is only
    // correct if the panels still DIM on the two permissionDenied states where
    // the visitor can read the dataset: a refused save and a refused image
    // load. Dropping the prop (which the first version of this change did)
    // leaves them bright and `aria-disabled=false` under the access card,
    // telling assistive tech they are live while the overlay makes them inert,
    // and it is strictly worse than what main rendered.
    //
    // Every call site, named one at a time so a failure says which panel.
    expect(PAGE).toMatch(/<ToolBar\s+disabled=\{!!permissionDenied\}/);
    expect(PAGE).toMatch(/<ActionPanel\s+disabled=\{!!permissionDenied\}/);
    expect(PAGE).toMatch(/<LabelBar\s+disabled=\{!!permissionDenied\}/);
    expect(PAGE).toMatch(/<ImageInfoBox disabled=\{!!permissionDenied\}/);
    expect(PAGE).toMatch(/<SaveButton disabled=\{!!permissionDenied\}/);

    // And exactly five, so the prop cannot be satisfied by some third element
    // while one of the panels above is quietly changed to a literal.
    const props = PAGE.match(/disabled=\{!!permissionDenied\}/g) ?? [];
    expect(props).toHaveLength(5);
  });

  it('the panels are dimmed INSIDE the withholding gate, not instead of it', () => {
    // Both facts at once, in order, so neither can be traded for the other: a
    // reader who cannot read the dataset gets no panels (the gate), and a
    // reader who can gets dimmed ones (the prop). Asserting them separately
    // leaves a version that only dims and never withholds, which is what the
    // row this change belongs to was filed about.
    expect(PAGE).toMatch(
      /\{!withheld && \(\s*<AnnotateLayout\s+tools=\{\(\s*<ToolBar\s+disabled=\{!!permissionDenied\}/,
    );
  });

  it('it is cleared everywhere permissionDenied is cleared', () => {
    // Otherwise a visitor whose role is granted while they wait keeps the card
    // dismissed but never gets the toolbar back. Three sites: the index
    // effect's own reset, the manual retry, and the recheck poll's success.
    const clears = PAGE.match(/setIndexRefused\(false\)/g) ?? [];
    const sharedClears = PAGE.match(/setPermissionDenied\(false\)/g) ?? [];
    expect(clears.length).toBe(sharedClears.length);
    expect(clears.length).toBe(3);
  });
});
