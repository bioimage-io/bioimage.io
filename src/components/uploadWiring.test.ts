import { readFileSync } from 'fs';
import path from 'path';

// Read as text, because a request that leaves the page by another way works in every other test. It
// would only miss the retries, or send something else than what the checksum was made from.
const page = readFileSync(path.join(__dirname, 'Upload.tsx'), 'utf8');

it('sends files in one way only', () => {
  expect(page.match(/await uploadFile\(\{/g)).toHaveLength(2);
  expect(page).not.toMatch(/axios|XMLHttpRequest|method: 'PUT'/);
});

it('takes the bytes of a file from one place only', () => {
  expect(page.match(/await bytesToSend\(/g)).toHaveLength(3);
  expect(page.match(/body: rdfBody|^\s+body,$/gm)).toHaveLength(2);
});
