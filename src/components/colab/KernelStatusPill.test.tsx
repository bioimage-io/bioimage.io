import React from 'react';
import { render, screen } from '@testing-library/react';
import KernelStatusPill from './KernelStatusPill';

describe('the kernel status pill', () => {
  it('says nothing when the kernel is idle', () => {
    // The review's finding, three times over: a green "Ready" badge in the
    // corner of a page whose reader never asked for a kernel.
    const { container } = render(<KernelStatusPill status="idle" />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('Ready')).toBeNull();
  });

  it('says nothing when there is no kernel at all', () => {
    expect(render(<KernelStatusPill status={undefined} />).container).toBeEmptyDOMElement();
    expect(render(<KernelStatusPill status={null} />).container).toBeEmptyDOMElement();
  });

  it.each([
    ['busy', 'Busy'],
    ['starting', 'Starting'],
    ['error', 'Error'],
  ] as const)('still speaks up when the kernel is %s', (status, label) => {
    // The control for the two cases above. Dropping the pill entirely would
    // satisfy them and would also lose the three states that explain
    // something the person can see happening.
    render(<KernelStatusPill status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByTestId('kernel-status')).toHaveAttribute('data-status', status);
  });

  it('is the only place this pill is built', () => {
    // Two identical copies existed, in two pages. A sweep rather than a
    // promise, because that is how they came to be identical and then
    // separately edited.
    //
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const codeOnly = (src: string) =>
      src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .map((line: string) => line.replace(/\/\/.*$/, ''))
        .join('\n');
    const offenders = fs
      .readdirSync(__dirname)
      .filter((f: string) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'KernelStatusPill.tsx')
      .filter((f: string) =>
        /kernelStatus\s*===\s*'idle'/.test(codeOnly(fs.readFileSync(path.join(__dirname, f), 'utf8'))),
      );
    expect(offenders).toEqual([]);
  });
});
