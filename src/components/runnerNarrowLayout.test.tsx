// The runner host at a phone width. Source-text plus a pure helper, and the limits are stated.
//
// WHAT THIS CANNOT SEE: whether the File menu is actually reachable. That lives inside a
// cross-origin iframe which jsdom never loads, so reachability is a browser measurement, by touch on
// an emulated phone. What a careless edit would break silently is the layout that makes it possible,
// which source text can hold on to: a minimum width on the host, a box around it that nothing can
// scroll, and the buttons that choose the side.
import { readFileSync } from 'fs';
import path from 'path';
import { RUNNER_MIN_WIDTH_PX, runnerHostOffset, runnerHostOverflows, viewerIsOutOfView } from '../utils/runnerLayout';

const page = () => readFileSync(path.join(__dirname, 'ArtifactDetails.tsx'), 'utf8');

describe('the runner host on a narrow screen', () => {
  it('asks for more width than the narrowest viewport the site is checked at', () => {
    // 390 px is that viewport, and the measured menu needed 474. A floor at or below either
    // number would leave the menu where it was.
    expect(RUNNER_MIN_WIDTH_PX).toBeGreaterThan(390);
    expect(RUNNER_MIN_WIDTH_PX).toBeGreaterThanOrEqual(474);
  });

  it('knows which viewports will overflow the host', () => {
    expect(runnerHostOverflows(390)).toBe(true);
    expect(runnerHostOverflows(RUNNER_MIN_WIDTH_PX - 1)).toBe(true);
    expect(runnerHostOverflows(RUNNER_MIN_WIDTH_PX)).toBe(false);
    expect(runnerHostOverflows(1440)).toBe(false);
  });

  it('gives the host that floor rather than a fixed width', () => {
    // A fixed width would break the desktop, where the host must fill the card.
    const source = page();
    expect(source).toContain('minWidth: `${RUNNER_MIN_WIDTH_PX}px`');
    expect(source).toMatch(/import \{[^}]*RUNNER_MIN_WIDTH_PX[^}]*\} from '..\/utils\/runnerLayout'/);
  });

  it('clips the box that holds the host instead of letting it scroll', () => {
    // A box that scrolls is scrolled by ImageJ itself while it starts, and a swipe on the frame
    // cannot undo it: File, Edit and Image stayed off the left edge on a phone.
    expect(page()).toContain("overflow: 'clip'");
    expect(page()).not.toContain("overflowX: 'auto'");
  });

  it('starts at the left side, where File is, and offers the other one', () => {
    expect(page()).toContain("useState<RunnerSide>('left')");
    expect(page()).toContain('left: runnerHostOffset(runnerSide)');
    expect(runnerHostOffset('left')).toBe('0px');
    expect(runnerHostOffset('right')).toBe('min(0px, calc(100% - 520px))');
  });

  it('shows the buttons below the width the host asks for, and nowhere else', () => {
    const css = readFileSync(path.join(__dirname, '../index.css'), 'utf8');
    expect(css).toContain(`@container runner-card (max-width: ${RUNNER_MIN_WIDTH_PX - 1}px)`);
    expect(css).toMatch(/\.runner-sides \{\s*display: none;/);
  });
});

describe('a viewer that starts below the window', () => {
  it('is out of view where it was measured not to start', () => {
    expect(viewerIsOutOfView(714, 664)).toBe(true);
    // In view at first, and pushed out by the text above it.
    expect(viewerIsOutOfView(714, 844)).toBe(true);
  });

  it('is left alone where there is room for it', () => {
    expect(viewerIsOutOfView(388, 900)).toBe(false);
    expect(viewerIsOutOfView(388, 600)).toBe(false);
  });

  it('is brought into view on opening, and the side starts over with another model', () => {
    expect(page()).toMatch(/viewerIsOutOfView\([^;]*\)\) \{\s*runnerPanelRef\.current\?\.scrollIntoView/);
    expect(page()).toMatch(/setRunnerSide\('left'\);\s*\}, \[id\]\);/);
  });
});
