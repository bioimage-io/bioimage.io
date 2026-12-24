/**
 * That both ways of publishing start the test run, held in place against their source.
 *
 * Whether it really happens on a click is shown in the browser by tests/publish-starts-test.spec.ts.
 * That one is not part of the unit suite, so this keeps the calls from being dropped by accident.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const body = (file: string, start: string, end: string) => {
  const source = readFileSync(join(__dirname, file), 'utf8');
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
};

describe.each([
  ['Accept in the review list', 'ReviewArtifacts.tsx', 'const handleAccept', 'const handleWithdrawRevision'],
  ['Publish on the edit page', 'Edit.tsx', 'const handlePublish', 'const getFileSize'],
])('%s', (_name, file, start, end) => {
  it('starts a test of the published version, after the status is written, without waiting', () => {
    const handler = body(file, start, end);
    const call = handler.indexOf('void testAfterPublishing(');
    expect(call).toBeGreaterThan(handler.indexOf('.commit('));
    expect(call).toBeGreaterThan(handler.indexOf("status: 'published'"));
  });
});

it('Accept still turns an existing report into a published one', () => {
  const handler = body('ReviewArtifacts.tsx', 'const handleAccept', 'const handleWithdrawRevision');
  expect(handler).toContain("type: 'published-model'");
  expect(handler).toContain('test-report-${shortId}');
});
