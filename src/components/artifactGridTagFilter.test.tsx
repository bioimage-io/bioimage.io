// What the ADDRESS does when the tag filter is used, asserted against the real grid.
//
// `tagSelection.test.tsx` covers the panel on its own, against a toy caller. That caller is not
// the thing that ships: it cannot catch the panel being wired up with the wrong `closeOnSelect`,
// and it cannot catch Clear all writing the wrong thing to the query string, because the toy
// keeps its selection in a useState rather than in the URL. Both of those were measured to pass
// every test in `src/components` while broken, which is what this file closes.
//
// So the two mutations this file exists for, both in ArtifactGrid.tsx:
//   - `closeOnSelect={true}` on the search row's TagSelection -> the first case goes red.
//   - `applyFilters({})` in handleClearTags, so Clear all writes nothing -> the second goes red.
//
// Scope: the address and the panel's open state. Fetching, ranking and layout are stubbed or
// measured elsewhere, the layout in a real browser because jsdom does not lay out.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '@testing-library/jest-dom';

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

// The partner strip rotates on a timer and fetches logos. Neither touches the address, and a
// live timer would leak out of every case here.
jest.mock('./PartnerScroll', () => () => <div data-testid="partner-scroll-stub" />);

// eslint-disable-next-line import/first
import { ArtifactGrid } from './ArtifactGrid';

// The oracle. Reading the address through the router is the point: asserting on a component's
// state instead would pass against a grid that never writes the query string at all.
const Address: React.FC = () => {
  const loc = useLocation();
  return <div data-testid="address">{`${loc.pathname}${loc.search}`}</div>;
};

const search = () => new URLSearchParams(
  (screen.getByTestId('address').textContent || '').split('?')[1] || '',
);

const renderGrid = (entry: string) => {
  mockStore.resourceType = 'model';
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ArtifactGrid type="model" />
      <Address />
    </MemoryRouter>,
  );
};

// The trigger's accessible name carries the active count once something is selected, so match on
// the prefix rather than the whole string.
const openPanel = async () => {
  await userEvent.click(screen.getByRole('button', { name: /^Filter by tags/i }));
  return screen.getByText('Filter by Tags');
};

describe('ArtifactGrid: the tag filter and the address', () => {
  it('writes each pick to the address and keeps the panel open for the next one', async () => {
    renderGrid('/models');
    await openPanel();

    await userEvent.click(screen.getByRole('button', { name: '2d', exact: true }));
    await waitFor(() => expect(search().get('tags')).toBe('2d'));
    // Still open: this is the half the toy caller cannot assert, because the wiring under test
    // is the prop ArtifactGrid passes and not the component's own default.
    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'unet', exact: true }));
    await waitFor(() => expect(search().get('tags')).toBe('2d,unet'));
    expect(screen.getByText('Filter by Tags')).toBeInTheDocument();
  });

  it('drops the tags parameter entirely when Clear all is used', async () => {
    renderGrid('/models?tags=2d,unet');
    await openPanel();

    await userEvent.click(screen.getByTestId('tag-filter-clear-all'));

    // Absent, not empty. `tags=` left behind is a filter of one empty tag as far as a pasted
    // link is concerned, so `has` is the assertion and not `get`.
    await waitFor(() => expect(search().has('tags')).toBe(false));
    expect(screen.queryByTestId('tag-filter-clear-all')).not.toBeInTheDocument();
  });

  it('leaves a typed query alone, because it clears tags and not the search box', async () => {
    // A deliberate decision rather than a side effect, so it gets a guard: the panel is
    // "Filter by Tags", and emptying someone's typed query from inside a tag dialog would be a
    // surprise.
    renderGrid('/models?q=nuclei&tags=2d');
    await openPanel();

    await userEvent.click(screen.getByTestId('tag-filter-clear-all'));

    await waitFor(() => expect(search().has('tags')).toBe(false));
    expect(search().get('q')).toBe('nuclei');
  });
});
