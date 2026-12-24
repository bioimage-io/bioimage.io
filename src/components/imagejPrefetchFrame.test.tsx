// The prefetch frame: WHEN it appears, what it points at, and that it goes away again.
//
// WHAT THIS COVERS. Whether the off-screen iframe is in the document for each combination of
// conditions, the URL it points at, and that it is hidden from assistive technology and from the
// keyboard. It also reads ModelRunner.tsx as text to check the runner and the prefetch cannot
// point at different pages, which is the one way this component could be silently useless.
//
// WHAT IT CANNOT SEE. jsdom does not fetch an iframe's src, so nothing here measures that the
// cache is warmed or that anything is faster. That is a browser measurement and it is recorded on
// the row, not asserted here. A green run means the frame is mounted under the right conditions,
// which is strictly weaker than the frame doing its job.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'fs';
import path from 'path';
import ImageJPrefetch from './ImageJPrefetch';
import { IMAGEJ_VIEWER_URL } from '../utils/imagejPrefetch';

const props = {
  isModel: true,
  canRun: true,
  isLoggedIn: true,
  runnerAlreadyOpen: false,
};

describe('ImageJPrefetch', () => {
  it('mounts an off-screen frame pointing at the viewer the runner opens', () => {
    render(<ImageJPrefetch {...props} />);
    const frame = screen.getByTestId('imagej-prefetch');
    expect(frame.getAttribute('src')).toBe(IMAGEJ_VIEWER_URL);
    expect(frame.getAttribute('aria-hidden')).toBe('true');
    expect(frame.getAttribute('tabindex')).toBe('-1');
  });

  it('renders nothing at all when the reader could not run the model', () => {
    const { container: notAModel } = render(<ImageJPrefetch {...props} isModel={false} />);
    expect(notAModel).toBeEmptyDOMElement();

    const { container: notRunnable } = render(<ImageJPrefetch {...props} canRun={false} />);
    expect(notRunnable).toBeEmptyDOMElement();

    const { container: signedOut } = render(<ImageJPrefetch {...props} isLoggedIn={false} />);
    expect(signedOut).toBeEmptyDOMElement();
  });

  it('removes itself once the real runner window is open', () => {
    const { rerender, container } = render(<ImageJPrefetch {...props} />);
    expect(screen.getByTestId('imagej-prefetch')).toBeInTheDocument();

    rerender(<ImageJPrefetch {...props} runnerAlreadyOpen />);
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps fetching once started, even if a condition flickers while the record loads', () => {
    // canRun is derived from a report that arrives asynchronously. Tearing the frame down and
    // putting it back would throw away whatever had already been fetched.
    const { rerender } = render(<ImageJPrefetch {...props} />);
    expect(screen.getByTestId('imagej-prefetch')).toBeInTheDocument();

    rerender(<ImageJPrefetch {...props} canRun={false} />);
    expect(screen.getByTestId('imagej-prefetch')).toBeInTheDocument();
  });

  it('tears the frame down when the record is no longer a model', () => {
    // Navigating from a model to a dataset. Sticky-once-started is about a flickering report,
    // not about navigation: a hidden JVM must not keep booting on a page with no Run button.
    const { rerender, container } = render(<ImageJPrefetch {...props} />);
    expect(screen.getByTestId('imagej-prefetch')).toBeInTheDocument();

    rerender(<ImageJPrefetch {...props} isModel={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('tears the frame down when the reader signs out', () => {
    const { rerender, container } = render(<ImageJPrefetch {...props} />);
    expect(screen.getByTestId('imagej-prefetch')).toBeInTheDocument();

    rerender(<ImageJPrefetch {...props} isLoggedIn={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('starts again when the reader opens another model', () => {
    // The teardown must not be one-way: a reader who leaves a model and comes back to one still
    // gets the head start.
    const { rerender } = render(<ImageJPrefetch {...props} />);
    rerender(<ImageJPrefetch {...props} isModel={false} />);
    rerender(<ImageJPrefetch {...props} isModel />);
    expect(screen.getByTestId('imagej-prefetch')).toBeInTheDocument();
  });
});

// THESE READ ModelRunner.tsx AS TEXT, and that is a deliberate second best.
//
// Rendering ModelRunner needs the Hypha context, the store and a reachable runner probe, so a
// render test for its status line is a far bigger fixture than the line deserves. A source-text
// assertion cannot see whether the component works, only whether the two properties below still
// hold in the file. Both are properties a careless edit would break silently, which is the case
// worth catching here.
describe('the runner and the prefetch point at one page', () => {
  const source = () => readFileSync(path.join(__dirname, 'ModelRunner.tsx'), 'utf8');

  it('leaves no second copy of the viewer URL in ModelRunner.tsx', () => {
    // Two call sites create the window (setup and reload). Both must use the shared constant,
    // otherwise a change of viewer would warm one page and open another.
    expect(source()).toContain('IMAGEJ_VIEWER_URL');
    expect(source()).not.toContain('https://ij.imjoy.io');
  });

  it('stands the prefetch down on the viewer window, not on the panel opening', () => {
    // The two are about 90 s apart on a cold cache at 1.5 Mbit/s, and a frame dropped at the
    // click loses every request it still had in flight. Wiring it to runnerMounted, which is what
    // the first version did, throws most of the prefetch away.
    const page = readFileSync(path.join(__dirname, 'ArtifactDetails.tsx'), 'utf8');
    expect(page).toContain('runnerAlreadyOpen={viewerWindowReady}');
    expect(page).toContain('onViewerReady={() => setViewerWindowReady(true)}');
  });

  it('no longer hard-codes the one-state startup message', () => {
    // "Initializing ImageJ.JS..." was shown from the first moment of the setup to the last, with
    // the model long since ready behind it. The wording now comes from runnerStartupStatus.
    //
    // Comment lines are allowed to quote the old message, and two of them do, which is why this
    // asks which LINES carry it rather than whether the file does. The first version of this
    // assertion failed on the component's own explanation of what it had replaced.
    const offending = source()
      .split('\n')
      .filter((line) => line.includes('Initializing ImageJ.JS'))
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
    expect(offending).toEqual([]);
    expect(source()).toContain('runnerStartupStatus');
  });
});
