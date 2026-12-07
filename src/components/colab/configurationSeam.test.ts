import fs from 'fs';
import path from 'path';

/**
 * The seam the training page mounts the dataset view through.
 *
 * WHY THIS FILE EXISTS AT ALL. `finetuneLabel` is passed by nothing in this
 * repository: the page that passes it lands after this branch, from another
 * lane. So on `main` it is an optional prop with no caller, which is exactly
 * the shape somebody deletes as dead code during a tidy-up, and the first
 * sign would be that lane's configuration view quietly becoming a dataset
 * page with two headers.
 *
 * WHAT IT CANNOT DO, said plainly rather than implied. This reads SOURCE. It
 * cannot tell you the header is really suppressed or that Back really
 * navigates; it can only tell you the decisions still go through
 * `finetuneLabel` rather than having been simplified away. `DatasetOverview`
 * is some 2400 lines behind a Hypha server, a router and a store, so a
 * mounting test is a harness in its own right and not justified by a
 * fifty-line seam. The behaviour is covered where it is used, by the
 * training lane's own guard on the page that passes the prop.
 */

const SRC = fs.readFileSync(
  path.join(__dirname, 'DatasetOverview.tsx'),
  'utf8',
);

describe('the configuration seam', () => {
  it('takes an optional label and derives one flag from it', () => {
    expect(SRC).toMatch(/finetuneLabel\?: string \| null;/);
    expect(SRC).toMatch(/const configuring = !!finetuneLabel;/);
  });

  it('opens on that label from the FIRST render, not after an effect', () => {
    // Both initialisers matter. With either one starting at its old value,
    // the component mounts as the dataset page for a frame and the split
    // and stats effects fire for the wrong mode before correcting.
    expect(SRC).toMatch(/useState\(finetuneLabel \?\? ''\)/);
    expect(SRC).toMatch(/useState\(!!finetuneLabel\)/);
  });

  it('follows the prop when it changes, so a link to another label moves it', () => {
    expect(SRC).toMatch(
      /useEffect\(\(\) => \{[\s\S]{0,200}?setSelectedLabel\(finetuneLabel\)[\s\S]{0,120}?\}, \[finetuneLabel\]\)/,
    );
  });

  it('suppresses its own header, because the host page draws one', () => {
    expect(SRC).toMatch(/\{!configuring && \(\s*\n\s*<>\s*\n\s*\{\/\* Header \*\/\}/);
  });

  it('has NO configuring arm in the Back handler, because it could not run', () => {
    // Round 1's finding, kept as a guard rather than only as a fix. The
    // header does not render in configuration mode, and the Back button is
    // inside the header, so any `configuring` branch in its handler is
    // unreachable. The previous version of this file ASSERTED such a branch
    // and passed, which is what a source guard does to dead code.
    const handler = SRC.slice(
      SRC.indexOf('onClick={() => (finetuneViewOpen'),
      SRC.indexOf('onClick={() => (finetuneViewOpen') + 160,
    );
    expect(handler).not.toMatch(/configuring/);
    // And the dataset page's own two arms are untouched.
    expect(SRC).toMatch(/finetuneViewOpen \? setFinetuneViewOpen\(false\) : navigate\('\/colab'\)/);
  });

  it('does not fall back to another label when the host named one', () => {
    // The second finding: `reloadLabels` dropping to `found[0]` meant the
    // host's breadcrumb said one label while the split builder edited
    // another, with no event to notice it by.
    expect(SRC).toMatch(/if \(configuring\) return finetuneLabel as string;/);
    expect(SRC).toMatch(/setLabelMissing\(configuring && !found\.some/);
    // The callback has to see the current values, or it decides against the
    // ones it was created with.
    expect(SRC).toMatch(/\}, \[artifactManager, artifactId, configuring, finetuneLabel\]\);/);
  });
});
