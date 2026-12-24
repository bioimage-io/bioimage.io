import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import FloatingBanners from './FloatingBanners';

/**
 * Banners lie over the action panel. Clicks go through them to the tools, and
 * only the button that opens the details takes any. userEvent refuses to click
 * an element whose computed pointer-events is none, as a browser does.
 */
it('lets clicks through a banner, except on its details button', async () => {
  render(
    <FloatingBanners
      banners={[
        { id: 1, message: 'Saved', type: 'success' },
        { id: 2, message: 'Failed', type: 'error', details: 'the full text' },
      ]}
    />,
  );
  for (const text of ['Saved', 'Failed']) {
    let el: HTMLElement | null = screen.getByText(text);
    while (el && !el.className.includes('MuiPaper-root')) el = el.parentElement;
    expect(getComputedStyle(el as HTMLElement).pointerEvents).toBe('none');
  }
  const details = screen.getAllByRole('button', { name: 'Show details' });
  expect(details).toHaveLength(1);
  await userEvent.click(details[0]);
  expect(await screen.findByText('the full text')).toBeInTheDocument();
});

it('takes clicks on the action of a banner', async () => {
  const onClick = jest.fn();
  render(<FloatingBanners banners={[{ id: 1, message: 'Failed', type: 'warning', action: { label: 'Try again', onClick } }]} />);
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onClick).toHaveBeenCalledTimes(1);
});
