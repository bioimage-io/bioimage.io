import { canRemoveFile, isInPreparedVersion } from './preparedVersion';

const prepared = [{ path: 'keep.txt' }, { path: 'gone.txt', _remove: true }, { _intent: 'new_version' }];

it('allows a file that the prepared version has', () => {
  expect(canRemoveFile(prepared, 'keep.txt')).toBe(true);
});

it('refuses one it does not have, which the server would take from the published version', () => {
  expect(canRemoveFile(prepared, 'only-published.onnx')).toBe(false);
  expect(canRemoveFile(prepared, 'gone.txt')).toBe(false);
  expect(canRemoveFile([{ _intent: 'new_version' }], 'keep.txt')).toBe(false);
});

it('stays out of the way of an edit in place and of a first draft', () => {
  expect(canRemoveFile([{ _intent: 'edit_version' }], 'keep.txt')).toBe(true);
  expect(canRemoveFile([{ _intent: 'new_artifact' }], 'keep.txt')).toBe(true);
  expect(canRemoveFile(null, 'keep.txt')).toBe(true);
});

it('finds nothing in a prepared version when none is being prepared any more', () => {
  expect(isInPreparedVersion(prepared, 'keep.txt')).toBe(true);
  expect(isInPreparedVersion([{ path: 'keep.txt' }, { _intent: 'edit_version' }], 'keep.txt')).toBe(false);
  expect(isInPreparedVersion(null, 'keep.txt')).toBe(false);
});
