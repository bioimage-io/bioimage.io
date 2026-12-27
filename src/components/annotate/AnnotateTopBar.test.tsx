import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useAnnotationStore } from '../../store/annotationStore';
import AnnotateTopBar, { AnnotateTopBarProps } from './AnnotateTopBar';

const mount = (over: Partial<AnnotateTopBarProps> = {}) => {
  const props = {
    backToDataset: true, onBack: jest.fn(), mayLeave: jest.fn(() => true), imageName: 'scan_0002', previous: 'scan_0001', next: 'scan_0003',
    onOpenImage: jest.fn(), onBrowse: jest.fn(), position: '2 of 3', account: <span>account</span>, ...over,
  };
  render(<MemoryRouter><AnnotateTopBar {...props} /></MemoryRouter>);
  return props;
};
const details = () => userEvent.click(screen.getByRole('button', { name: /Show image details/ }));
beforeEach(() => useAnnotationStore.setState({ imageWidth: 696, imageHeight: 520 }));

it('holds the way back, the image and the account, and no label, help or tutorial', () => {
  mount();
  expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
    'Back to dataset', 'Previous image', 'scan_0002. Show image details', 'Next image',
  ]);
  expect(screen.getByRole('link', { name: 'BioImage.IO' })).toBeInTheDocument();
  expect(screen.getByText('account')).toBeInTheDocument();
});

it('opens the images beside this one, and offers none past the ends', async () => {
  const p = mount({ next: null });
  await userEvent.click(screen.getByRole('button', { name: 'Previous image' }));
  expect(p.onOpenImage).toHaveBeenCalledWith('scan_0001');
  const last = screen.getByRole('button', { name: 'Next image' });
  last.focus();
  expect(last).toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Enter}');
  expect(last).toHaveFocus();
  expect(p.onOpenImage).toHaveBeenCalledTimes(1);
});

it('shows the details only when asked, and only those that are known', async () => {
  mount({ facts: { channels: 2, timePoints: 93, pixelSize: '0.65 × 0.65 µm' } });
  expect(screen.queryByRole('dialog')).toBeNull();
  await details();
  const box = screen.getByRole('dialog', { name: 'Image details' });
  ['Size696 × 520 px', 'Channels2', 'Time points93', 'Pixel size0.65 × 0.65 µm', 'Image2 of 3'].forEach((t) => expect(box).toHaveTextContent(t));
  expect(box).not.toHaveTextContent('Z slices');
  expect(box).not.toHaveTextContent('256 px');
});

it('says in the details that a small image segments worse, and leads to the list of images', async () => {
  useAnnotationStore.setState({ imageWidth: 100, imageHeight: 100 });
  const p = mount({ fineTunedRun: 'run-7' });
  await details();
  expect(screen.getByRole('dialog')).toHaveTextContent('Below 256 px');
  expect(screen.getByRole('dialog')).toHaveTextContent('your fine-tuned model from run run-7');
  await userEvent.click(screen.getByRole('button', { name: 'Browse all images' }));
  expect(p.onBrowse).toHaveBeenCalled();
});

it('names no image when none may be shown, and does not call a list of datasets the dataset', () => {
  mount({ imageName: null, backToDataset: false });
  expect(screen.queryByRole('button', { name: /image/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
});

it('keeps the page when leaving by the logo is refused', async () => {
  const p = mount({ mayLeave: jest.fn(() => false) });
  const link = screen.getByRole('link', { name: 'BioImage.IO' });
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  link.dispatchEvent(click);
  expect(p.mayLeave).toHaveBeenCalled();
  expect(click.defaultPrevented).toBe(true);
});

it('opens no other image while this one is being worked on', async () => {
  const p = mount({ busy: true });
  await userEvent.click(screen.getByRole('button', { name: 'Next image' }));
  await details();
  expect(screen.getByRole('button', { name: 'Browse all images' })).toBeDisabled();
  expect(p.onOpenImage).not.toHaveBeenCalled();
});
