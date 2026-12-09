import React from 'react';
import { useSharedKernel } from '../colab/KernelContext';

/**
 * A stand-in for a page under `/training/*` that reads the shared kernel.
 *
 * In its own module, and not in the test file, for a mechanical reason: a
 * `jest.mock` factory is hoisted above the imports, so it cannot close over a
 * component defined with `const` in the test (that binding is still
 * uninitialised when `TrainingPage` first requires the mocked page). A factory
 * CAN `require` this file, because that runs when the factory is invoked.
 *
 * It calls the real `useSharedKernel`. That is the point of it: the subject
 * under test is whether the route supplies a context, so the hook that reads
 * the context must not be stubbed.
 */

export const probeState: { kernelStatus: string[]; contexts: unknown[] } = {
  kernelStatus: [],
  contexts: [],
};

/**
 * How many kernel providers actually MOUNTED in the last render.
 *
 * Counting contexts from the probe cannot do this, and a reviewer proved it:
 * the probe pushes one context per render however many providers sit above it,
 * so a length of 1 holds whenever it renders at all, and a deliberately nested
 * second provider left all nine cases green. Counting has to happen in the
 * provider, so the test file wraps the real one in a mount counter.
 */
export const providerMounts = { count: 0 };

export const resetProbeState = () => {
  probeState.kernelStatus.length = 0;
  probeState.contexts.length = 0;
  providerMounts.count = 0;
};

const KernelProbe: React.FC<{ label: string }> = ({ label }) => {
  const ctx = useSharedKernel();
  probeState.kernelStatus.push(String(ctx.kernelStatus));
  probeState.contexts.push(ctx);
  return <div data-testid={`probe-${label}`}>{label} reached the kernel context</div>;
};

export default KernelProbe;
