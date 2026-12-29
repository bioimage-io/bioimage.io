import { webcrypto } from 'crypto';
import { TextEncoder as NodeTextEncoder } from 'util';
import { calculateSHA256, calculateFileSHA256 } from './sha256';

// TWO BROWSER GLOBALS THIS jsdom DOES NOT HAVE, both of which calculateSHA256 uses: Web Crypto
// (crypto.subtle.digest) and TextEncoder. Without them these cases fail on the ENVIRONMENT rather
// than on anything they assert, which is the kind of red that gets a suite called flaky and then
// skipped. A real browser has both natively, so polyfilling from Node tests the same code path
// the browser runs rather than a substitute for it.
if (!(global as any).crypto?.subtle) {
  Object.defineProperty(global, 'crypto', { value: webcrypto, configurable: true });
}
if (typeof (global as any).TextEncoder === 'undefined') {
  (global as any).TextEncoder = NodeTextEncoder;
}

/**
 * A stand-in for a browser File that RECORDS how it was read.
 *
 * This is the whole point of the suite. The design forbids reading a large file into memory, and
 * the drop path satisfies that today by hashing in chunks and streaming the upload. Nothing stops
 * a later change from "simplifying" it to `calculateSHA256(await file.arrayBuffer())`, which would
 * be correct, would pass any hash-value test, and would put a multi-GB weight in the tab's memory.
 *
 * So these cases assert HOW the bytes were read, not just the digest. `reads` records the size of
 * every slice taken, so a single whole-file read is visible as one entry the size of the file.
 */
function spyFile(name: string, size: number, byte = 7) {
  const reads: number[] = [];
  const makeBuffer = (n: number) => new Uint8Array(n).fill(byte).buffer;
  const f: any = {
    name,
    size,
    slice(start: number, end: number) {
      const len = Math.max(0, Math.min(end, size) - start);
      return { arrayBuffer: async () => { reads.push(len); return makeBuffer(len); } };
    },
    async arrayBuffer() { reads.push(size); return makeBuffer(size); },
  };
  return { file: f as File, reads };
}

describe('hashing a large file never reads it whole', () => {
  const EIGHT_MB = 8 * 1024 * 1024;

  it('reads a 40 MB file in bounded chunks, not in one go', async () => {
    const { file, reads } = spyFile('weights.pt', 40 * 1024 * 1024);
    const hash = await calculateFileSHA256(file);

    expect(hash).toHaveLength(64);
    // The property that matters: no single read is the size of the file.
    expect(Math.max(...reads)).toBeLessThanOrEqual(EIGHT_MB);
    expect(reads.length).toBeGreaterThan(1);
    // And every byte was still covered, so the bound is not achieved by reading less.
    expect(reads.reduce((a, b) => a + b, 0)).toBe(40 * 1024 * 1024);
  });

  // Simulated rather than allocated: the point is the
  // read pattern, and actually allocating a gigabyte in a test would be the fault under test.
  it('a 1 GB file is read in chunks whose peak is 8 MB', async () => {
    const GB = 1024 * 1024 * 1024;
    const { file, reads } = spyFile('big.pt', GB);
    await calculateFileSHA256(file);
    expect(Math.max(...reads)).toBeLessThanOrEqual(EIGHT_MB);
    expect(reads.reduce((a, b) => a + b, 0)).toBe(GB);
    expect(reads).toHaveLength(GB / EIGHT_MB);
  });

  it('CONTROL the chunked hash agrees with hashing the same bytes in one buffer', async () => {
    // If the chunked path returned a different digest the bound would be worthless, because the
    // value would be wrong and someone would "fix" it by reading the file whole.
    const size = 20 * 1024 * 1024;
    const { file } = spyFile('x.bin', size, 3);
    const chunked = await calculateFileSHA256(file);
    const whole = await calculateSHA256(new Uint8Array(size).fill(3).buffer);
    expect(chunked).toBe(whole);
  });
});

describe('a small file takes the simple path, and still hashes correctly', () => {
  // A REAL File here, not the spy: below the threshold calculateFileSHA256 uses FileReader, which
  // needs an actual Blob and cannot read a stub. So this case cannot observe the read pattern, and
  // it does not claim to. What it does assert is that the two paths agree, which is the thing that
  // would break if the threshold moved or the simple branch rotted unnoticed.
  it('agrees with hashing the same bytes directly', async () => {
    const bytes = new Uint8Array(1024).fill(5);
    const small = new File([bytes], 'tiny.bin');
    expect(small.size).toBeLessThan(10 * 1024 * 1024);
    const viaFile = await calculateFileSHA256(small);
    const viaBuffer = await calculateSHA256(bytes.buffer);
    expect(viaFile).toBe(viaBuffer);
  });
});

describe('calculateSHA256 on text, which is what the descriptor path uses', () => {
  it('hashes a string to 64 hex characters', async () => {
    const hash = await calculateSHA256('name: affable-shark\n');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('CONTROL different text gives a different digest', async () => {
    const a = await calculateSHA256('a');
    const b = await calculateSHA256('b');
    expect(a).not.toBe(b);
  });
});
