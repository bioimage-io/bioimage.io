import { act, render } from '@testing-library/react';
import { useHyphaStore } from '../store/hyphaStore';
import { beginSending } from '../utils/sending';
import { useFollowLogin } from './useFollowLogin';

const Page = () => { useFollowLogin(); return null; };
const elsewhere = (newValue: string | null) => act(() => {
  window.dispatchEvent(new StorageEvent('storage', { key: 'tokenExpiry', newValue }));
});

let reconnect: jest.Mock;
beforeEach(() => {
  reconnect = jest.fn(() => Promise.resolve());
  useHyphaStore.setState({ reconnect, connectionStatus: 'connected' });
});

test('goes on as whoever has logged in in another tab, once', () => {
  render(<Page />);
  expect(reconnect).not.toHaveBeenCalled();
  elsewhere('2027-01-01');
  expect(reconnect).toHaveBeenCalledTimes(1);
});

test('a login that comes while something is being sent is not forgotten when the page is left', () => {
  const first = render(<Page />);
  let end = () => {};
  act(() => { end = beginSending(); });
  elsewhere('2027-01-02');
  first.unmount();
  render(<Page />);
  expect(reconnect).not.toHaveBeenCalled();
  act(() => end());
  expect(reconnect).toHaveBeenCalledTimes(1);
});

test('a login while no such page is open is followed by the next one', () => {
  elsewhere('2027-01-03');
  expect(reconnect).not.toHaveBeenCalled();
  render(<Page />);
  expect(reconnect).toHaveBeenCalledTimes(1);
});

test('a login that has ended again is not followed', () => {
  elsewhere('2027-01-04');
  elsewhere(null);
  render(<Page />);
  expect(reconnect).not.toHaveBeenCalled();
});
