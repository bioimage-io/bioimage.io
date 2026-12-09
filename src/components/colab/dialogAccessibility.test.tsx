import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CreateDatasetModal from './CreateDatasetModal';
import LabelManager from './LabelManager';

/**
 * Two findings the end-to-end lane measured against the live site, as tests.
 *
 * 1. Escape did not close the Create dataset dialog. Every other overlay on
 *    the site closes this way, so a person expects it here.
 * 2. Form fields carried a placeholder where a label belongs, so their
 *    accessible name was empty. That is how the e2e lane found it: the field
 *    could not be reached by an accessible-name locator at all.
 *
 * Both are asserted by MOUNTING and by asking for the control the way a
 * screen reader or an assistive-technology locator would, with
 * `getByLabelText`. A source guard would have passed on the broken version,
 * because the broken version HAD a <label> element: what it did not have was
 * an association between that label and the control. Only a render can tell
 * those apart.
 */

jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  createColabDataset: jest.fn(),
}));
jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  registerDataset: jest.fn(),
  createLabel: jest.fn(),
}));

describe('Create dataset dialog', () => {
  const mount = (onClose = jest.fn()) => {
    render(
      <CreateDatasetModal
        server={{}}
        user={{ id: 'github|1' }}
        artifactManager={{}}
        onClose={onClose}
        onCreated={jest.fn()}
      />,
    );
    return onClose;
  };

  it('closes on Escape', async () => {
    const onClose = mount();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('names every field, so each can be reached by its label', () => {
    mount();
    // getByLabelText THROWS when the name is missing, which is the whole
    // point: with the placeholder standing in for a label, all three of these
    // fail, and they fail whether or not a <label> element is on screen.
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText(/Description/)).toBeInTheDocument();
    // The folder control is a button and is named by its own text; see the
    // folder-button cases below.
  });

  it('types into the field the LABEL points at, not merely a field', async () => {
    // The control. Without it, `htmlFor` pointing at the wrong element would
    // still satisfy the case above: an id that resolves to something is
    // enough for `getByLabelText` to return a node. This asserts the node it
    // returns is the one that takes the dataset name.
    mount();
    const field = screen.getByLabelText('Name');
    await userEvent.type(field, 'plate G1');
    expect(field).toHaveValue('plate G1');
  });
});

describe('the folder button in the Create dataset dialog', () => {
  // A <label htmlFor> pointing at a button REPLACES the button's own name, so
  // it was announced as "Local images (optional)" and its visible text
  // ("Choose a folder to mount", then the folder's name) never was. WCAG 2.5.3,
  // Label in Name. Only a name-based query can see this: a render looks fine.
  const realPicker = (window as any).showDirectoryPicker;
  afterEach(() => {
    (window as any).showDirectoryPicker = realPicker;
  });
  const mount = () =>
    render(
      <CreateDatasetModal
        server={{}}
        user={{ id: 'github|1' }}
        artifactManager={{}}
        onClose={jest.fn()}
        onCreated={jest.fn()}
      />,
    );

  it('is named by the words it shows', () => {
    (window as any).showDirectoryPicker = jest.fn();
    mount();
    const button = screen.getByRole('button', { name: /choose a folder to mount/i });
    expect(button).toBeInTheDocument();
    // The heading still tells a screen-reader user what the button is for,
    // as its description rather than as its name.
    expect(button).toHaveAccessibleDescription(/Local images/);
  });

  it('takes the folder name as its name once a folder is chosen', async () => {
    (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({
      name: 'plate-G1',
      // An empty folder: the name is what this case is about.
      values: async function* values() {},
    });
    mount();
    await userEvent.click(screen.getByRole('button', { name: /choose a folder to mount/i }));
    expect(await screen.findByRole('button', { name: /plate-G1 \(0 images\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Local images/ })).toBeNull();
  });

  it('leaves the names of the other fields as they were (control)', () => {
    mount();
    expect(screen.getByLabelText('Name')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText(/Description/).tagName).toBe('TEXTAREA');
    expect(screen.getByRole('button', { name: 'Create dataset' })).toBeInTheDocument();
  });
});

describe('the new-label form', () => {
  const mount = () =>
    render(
      <LabelManager
        server={{}}
        artifactId="bioimage-io/annotation-abc"
        role="owner"
        labels={[]}
        labelTotals={{}}
        totalImages={0}
        selectedLabel=""
        shownLabels={[]}
        onToggleShown={jest.fn()}
        colours={{}}
        onLabelsChanged={jest.fn()}
        onDeleteLabel={jest.fn()}
      />,
    );

  it('names its two fields once the form is open', async () => {
    mount();
    // The form is behind a toggle, so the negative has to be anchored on the
    // form being OPEN. Asserting the names without this click would pass on a
    // component that renders no form at all.
    await userEvent.click(screen.getByRole('button', { name: '+ New label' }));
    expect(screen.getByLabelText('Label name')).toBeInTheDocument();
    expect(screen.getByLabelText(/Label description/)).toBeInTheDocument();
  });

  it('keeps those labels off the screen, because the column is narrow', async () => {
    // The fix must not change the layout. `sr-only` keeps the label in the
    // accessibility tree and out of the visual flow; if someone later swaps
    // it for a visible label this case says so, rather than the change
    // arriving silently in a sidebar that is already tight.
    mount();
    await userEvent.click(screen.getByRole('button', { name: '+ New label' }));
    const label = screen.getByText('Label name', { selector: 'label' });
    expect(label).toHaveClass('sr-only');
  });
});
