import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { KernelProvider, useSharedKernel } from '../colab/KernelContext';
import TrainingPage from './TrainingPage';
import { probeState, providerMounts, resetProbeState } from './trainingKernelProvider.probe';

/**
 * The training route must supply a kernel context, because the view it renders
 * requires one.
 *
 * WHY THIS FILE EXISTS, and why the existing tests did not catch the crash it
 * guards. The published page went blank on the whole training route: user
 * menu, Train a model, a dataset, its label chip, and the body went to zero
 * characters with "useSharedKernel must be used within a KernelProvider". The
 * same dataset reached through the Colab route rendered fine, which is what
 * localises the fault to the route rather than to the view.
 *
 * `DatasetOverview` is mounted by tests already, and they pass. They pass
 * because they `jest.mock('./KernelContext')` wholesale and hand the hook a
 * stub, which makes every one of them green whether or not any route in the
 * application mounts a provider. **So this file deliberately uses the REAL
 * `KernelContext`.** Nothing here mocks it. The provider's presence in the
 * component tree is the entire subject, so stubbing the thing that reads it
 * would leave the test measuring itself.
 *
 * It also does not mock `TrainingPage`, for the same reason: the fix is a
 * wrapper in that component, so the component has to be the real one.
 */

// What a route's element needs is a kernel context, not any particular page, so
// the pages are stood in for by a probe that calls the real hook. The probe is
// the honest minimum: it fails in exactly the way the published page failed,
// and it does not drag the Hypha store, the broker and the artifact manager
// into a test about a React provider.
//
// What the probe does NOT establish is that the real pages reach that hook.
// That is a separate claim and it is measured separately, in the last case
// here, by mounting the real `DatasetOverview`.
// `KernelContext` is mocked ONLY to count provider mounts, and the mock keeps
// every real export: `jest.requireActual` is spread, the real context object and
// the real `useSharedKernel` are re-exported untouched, and the wrapper
// delegates to the real `KernelProvider`. So the hook still throws without a
// provider and the idle-state cases still read the real provider's state.
//
// The counting has to live HERE rather than in the probe. A reviewer showed why:
// the probe pushes one context per render however many providers sit above it,
// so `contexts.length === 1` held even with a second provider nested inside the
// first, and the nesting case this file claimed to make was green on the mutant.
jest.mock('../colab/KernelContext', () => {
  const actual = jest.requireActual('../colab/KernelContext');
  const ReactLib = require('react');
  const harness = require('./trainingKernelProvider.probe');
  const CountingProvider = (props: { children?: React.ReactNode }) => {
    // An effect, so this counts provider INSTANCES rather than renders: a
    // provider that re-rendered would otherwise read as two.
    ReactLib.useEffect(() => {
      harness.providerMounts.count += 1;
    }, []);
    return ReactLib.createElement(actual.KernelProvider, props);
  };
  return { ...actual, KernelProvider: CountingProvider };
});

jest.mock('../../pages/FinetunePage', () => {
  const Probe = require('./trainingKernelProvider.probe').default;
  return { __esModule: true, default: () => <Probe label="finetune" /> };
});

jest.mock('../../pages/TrainingRunsPage', () => {
  const Probe = require('./trainingKernelProvider.probe').default;
  return { __esModule: true, default: () => <Probe label="runs" /> };
});

jest.mock('./TrainingLanding', () => {
  const Probe = require('./trainingKernelProvider.probe').default;
  return { __esModule: true, default: () => <Probe label="landing" /> };
});

const at = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/training/*" element={<TrainingPage />} />
      </Routes>
    </MemoryRouter>,
  );

describe('the training route and the kernel context', () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    resetProbeState();
    // React logs the component stack for a thrown render. Silenced so a
    // deliberately-throwing case does not bury the run in red text, and
    // restored afterwards so a real warning in another case is still visible.
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  // The reported crash. Red before the fix, with the message the published
  // page printed.
  it('renders the finetune route instead of throwing for a missing provider', () => {
    expect(() => at('/training/my-dataset/finetune')).not.toThrow();
    expect(screen.getByTestId('probe-finetune')).toBeInTheDocument();
  });

  // The provider wraps every route under /training, so the two that do not
  // need a kernel must not have been broken by gaining one.
  it('renders the landing route', () => {
    expect(() => at('/training')).not.toThrow();
    expect(screen.getByTestId('probe-landing')).toBeInTheDocument();
  });

  it('renders the runs route', () => {
    expect(() => at('/training/my-dataset/runs')).not.toThrow();
    expect(screen.getByTestId('probe-runs')).toBeInTheDocument();
  });

  it('sends a bare dataset to the finetune route rather than treating it as an error', () => {
    expect(() => at('/training/my-dataset')).not.toThrow();
    expect(screen.getByTestId('probe-finetune')).toBeInTheDocument();
  });

  // The reason a provider is an acceptable fix at all. If mounting it booted
  // Python, this change would put a 30-60 second spin-up in front of every
  // reader of the training page, including one who never touches it.
  it('leaves the kernel idle on mount, so no Python boot was added to the page', () => {
    at('/training/my-dataset/finetune');
    expect(probeState.kernelStatus).toEqual(['idle']);
  });

  it('does not request a kernel just because the page mounted', () => {
    at('/training/my-dataset/finetune');
    const ctx = probeState.contexts[0] as { isReady: boolean; executeCode: unknown };
    // `executeCode` is null until a kernel has actually been created, and
    // `isReady` false. Both are read from the real provider, so they say the
    // boot path was not entered rather than that a mock was not called.
    expect(ctx.isReady).toBe(false);
    expect(ctx.executeCode).toBeNull();
  });

  // Exactly ONE provider mounts on this route. The alternative fix is to wrap
  // `FinetunePage`, which is ALSO rendered under ColabPage's provider, and that
  // would nest a second independent kernel context on the Colab route: a folder
  // mounted on the inner kernel while the outer status pill reads idle, with
  // nothing to say the two disagree.
  //
  // This counts PROVIDERS, via the mock above, because counting contexts from
  // the probe does not work: that version was green on a nested-provider
  // mutant. Verified by re-running that mutation against this case.
  it('mounts exactly one kernel provider on the training route', () => {
    at('/training/my-dataset/finetune');
    expect(providerMounts.count).toBe(1);
  });

  // It DOES shadow an outer provider, and the name says so, because the earlier
  // name said the opposite and only passed by comparing lengths. A reviewer
  // asserted identity against the outer context and it failed: the inner tree
  // gets `TrainingPage`'s provider, not the one above it.
  //
  // That is accepted rather than fixed. `App.tsx` routes `/training/*` as a
  // sibling of `/colab/*`, so the nesting below cannot occur in the
  // application; the case exists to record the behaviour for whoever next
  // considers rendering this component inside another provider.
  it('shadows an outer provider, which is accepted because this route is never nested', () => {
    const seen: unknown[] = [];
    const Outer: React.FC = () => {
      seen.push(useSharedKernel());
      return null;
    };
    render(
      <KernelProvider>
        <Outer />
        <MemoryRouter initialEntries={['/training/my-dataset/finetune']}>
          <Routes>
            <Route path="/training/*" element={<TrainingPage />} />
          </Routes>
        </MemoryRouter>
      </KernelProvider>,
    );
    expect(seen).toHaveLength(1);
    expect(probeState.contexts).toHaveLength(1);
    // The claim, asserted rather than implied: a DIFFERENT context object.
    expect(probeState.contexts[0]).not.toBe(seen[0]);
    // And two providers really are mounted in this arrangement, which is what
    // makes the count above meaningful rather than a constant.
    expect(providerMounts.count).toBe(2);
  });
});

describe('what makes the provider necessary', () => {
  // The claim the probe cannot make. The probe calls the hook because I wrote
  // it that way; this case shows the REAL view the training route renders needs
  // the context, using the real component and the real hook. It is green both
  // before and after the fix on purpose: it is the requirement, not the
  // regression.
  it('DatasetOverview throws without a provider, which is why the route must mount one', () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    // Required lazily so the module graph is only pulled in for this case.
    const DatasetOverview = require('../colab/DatasetOverview').default;
    expect(() =>
      render(
        <MemoryRouter>
          <DatasetOverview
            artifactId="bioimage-io/my-dataset"
            server={{}}
            user={{}}
            artifactManager={{}}
            finetuneLabel="cells"
          />
        </MemoryRouter>,
      ),
    ).toThrow(/useSharedKernel must be used within a KernelProvider/);
    errorSpy.mockRestore();
  });
});
