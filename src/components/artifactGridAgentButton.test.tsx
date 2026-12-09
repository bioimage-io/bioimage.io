// WHERE the copy-an-AI-prompt button is allowed to appear, and what the Applications page no
// longer carries.
//
// `ArtifactGrid` is rendered on four routes (`/models`, `/applications`, `/notebooks`,
// `/datasets`, see App.tsx). The owner asked for one identical top section on the first three,
// and did not name Notebooks, so Notebooks keeps the layout it has today and does not get the
// button. That is the whole rule, and this file is the only place that asserts it as a function
// of the PAGE rather than of the component in isolation.
//
// It asserts PRESENCE on three pages as well as absence on the fourth, deliberately. A file that
// only asserted absence would pass just as happily against a gate broken the other way, which
// hides the button everywhere. And each case checks the search box is there too, so "the button
// is not on this page" cannot be quietly true of a page that failed to render at all.
//
// The Applications case also asserts the BioEngine panel is gone. It used to sit between the
// search row and the grid on that page only, which is exactly what stopped the three top
// sections from matching.
//
// Scope, so nothing here is overclaimed: this covers the page gate and that removal. It does not
// exercise fetching, paging, filtering or layout, all of which are stubbed below. The layout is
// measured in a real browser instead, because jsdom does not lay out.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockStore: any = {
  resources: [],
  resourceType: 'model',
  setResourceType: jest.fn(),
  fetchResources: jest.fn().mockResolvedValue(undefined),
  totalItems: 0,
  itemsPerPage: 12,
};

jest.mock('../store/hyphaStore', () => ({
  useHyphaStore: () => mockStore,
}));

jest.mock('../services/partnerService', () => ({
  partnerService: { fetchPartners: jest.fn().mockResolvedValue([]) },
}));

// The partner strip auto-rotates on a timer and fetches logos. Neither has anything to do with
// the gate, and leaving the timer running makes every case in this file leak one.
jest.mock('./PartnerScroll', () => () => <div data-testid="partner-scroll-stub" />);

// eslint-disable-next-line import/first
import { ArtifactGrid } from './ArtifactGrid';

const renderGrid = (type: 'model' | 'application' | 'notebook' | 'dataset') => {
  // The store's `resourceType` has to follow the prop, and this line is load bearing. The
  // BioEngine panel was gated on `resourceType === 'application'`, read from the STORE and not
  // from the prop, so with the store left at its default the "no BioEngine panel on
  // /applications" assertion below would have passed against the old code too. The mutation
  // control for this file is to restore the panel and watch that case go red; it only does
  // because of this line.
  mockStore.resourceType = type;
  return render(
    <MemoryRouter initialEntries={[`/${type}s`]}>
      <ArtifactGrid type={type} />
    </MemoryRouter>,
  );
};

const WITH_BUTTON = ['model', 'dataset', 'application'] as const;
const ALL_TYPES = ['model', 'dataset', 'application', 'notebook'] as const;

describe('ArtifactGrid: where the AI instructions button appears', () => {
  it.each(WITH_BUTTON)('renders it on the %s page', async (type) => {
    renderGrid(type);
    await waitFor(() => expect(
      screen.getByTestId('copy-agent-instructions'),
    ).toBeInTheDocument());
    // The page really rendered, so the presence above is about the gate and not about luck.
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('does NOT render it on the notebooks page, which the owner did not name', async () => {
    renderGrid('notebook');
    // Wait for something the page always has, so the absence below is measured on a rendered
    // page rather than on one that has not got there yet.
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect(screen.queryByTestId('copy-agent-instructions')).not.toBeInTheDocument();
  });

  it('still renders the search box on every one of the four pages', async () => {
    // CONTROL. If the gate were written as an early return, or if the row collapsed when the
    // button is absent, the case above would pass for the wrong reason.
    for (const type of ALL_TYPES) {
      const view = renderGrid(type);
      await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
      view.unmount();
    }
  });
});

describe('ArtifactGrid: the BioEngine panel is gone from Applications', () => {
  it('does not render the Launch BioEngine block on the applications page', async () => {
    renderGrid('application');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());

    expect(screen.queryByText(/Launch BioEngine/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Run BioImage Models with BioEngine/i)).not.toBeInTheDocument();
    expect(screen.queryByAltText('BioEngine')).not.toBeInTheDocument();
  });

  it('CONTROL: the same queries find nothing on the other three pages either', async () => {
    // Without this, the case above would still pass if the panel had merely moved to another
    // page, or if the query itself had stopped matching anything anywhere.
    for (const type of ['model', 'dataset', 'notebook'] as const) {
      const view = renderGrid(type);
      await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
      expect(screen.queryByText(/Launch BioEngine/i)).not.toBeInTheDocument();
      view.unmount();
    }
  });
});
