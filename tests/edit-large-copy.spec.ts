/**
 * A new version of a model carries every file of the one before, also weights of several gigabytes,
 * and the browser does not hold them in its memory.
 *
 * NOTHING HERE IS LIVE. The file comes from a server on this machine and goes back to it, and the
 * artifact manager is made up. A file of this size must never be sent through the real server for a
 * test: it can take it out of memory for everybody. Needs a dev server, because a production build has
 * no `__hyphaStore`. EDIT_SPEC_LARGE_MB sets the size.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { BASE_URL } from './baseUrl';

const MB = 1024 * 1024;
const SIZE = Number(process.env.EDIT_SPEC_LARGE_MB || 2560) * MB;
const YAML = 'id: a-model\nname: made up\ntype: generic\nversion: 1.0.0\n';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

/** The byte at a place of the large file, so that a part sent in the wrong place is noticed. */
const byteAt = (at: number) => Math.floor(at / 65536) % 251;

let server: Server;
let base: string;
const seen = { reads: [] as string[], open: 0, mostOpen: 0, received: 0, wrong: 0, stored: {} as Record<string, number> };

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Expose-Headers', 'ETag');
    if (req.method === 'OPTIONS') { res.end(); return; }
    const name = url.pathname.slice(1);
    if (req.method === 'PUT') {
      let at = Number(url.searchParams.get('at') ?? 0);
      let bytes = 0;
      req.on('data', (chunk: Buffer) => {
        if (name === 'big.bin' && (chunk[0] !== byteAt(at) || chunk[chunk.length - 1] !== byteAt(at + chunk.length - 1))) seen.wrong += 1;
        at += chunk.length;
        bytes += chunk.length;
      });
      req.on('end', () => {
        seen.stored[name] = (seen.stored[name] ?? 0) + bytes;
        res.setHeader('ETag', '"etag"');
        res.end();
      });
      return;
    }
    if (name === '__stored') { res.end(JSON.stringify(seen.stored)); return; }
    if (name !== 'big.bin') { res.end(name === 'rdf.yaml' ? YAML : 'small'); return; }
    seen.reads.push(req.headers.range ?? 'whole');
    seen.open += 1;
    seen.mostOpen = Math.max(seen.mostOpen, seen.open);
    res.on('close', () => { seen.open -= 1; });
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    let at = range ? Number(range[1]) : 0;
    const end = range ? Number(range[2]) + 1 : SIZE;
    res.writeHead(range ? 206 : 200, { 'Content-Length': end - at });
    // One read in ten breaks off half way.
    const breaksAt = seen.reads.length % 10 === 5 ? at + Math.floor((end - at) / 2) : Infinity;
    const more = () => {
      while (at < end) {
        if (at >= breaksAt) { res.destroy(); return; }
        const next = Math.min(end, (Math.floor(at / 65536) + 1) * 65536);
        const goOn = res.write(Buffer.alloc(next - at, byteAt(at)));
        at = next;
        if (!goOn) { res.once('drain', more); return; }
      }
      res.end();
    };
    more();
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => { server?.close(); });

/** The memory of the browser this test started, all of its processes together. */
function browserMemory(): number {
  const parents = execFileSync('ps', ['-eo', 'pid=,ppid=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const mine = new Set([process.pid]);
  for (let grown = true; grown;) {
    grown = false;
    for (const [pid, parent] of parents) if (mine.has(parent) && !mine.has(pid)) { mine.add(pid); grown = true; }
  }
  mine.delete(process.pid);
  let kb = 0;
  for (const pid of Array.from(mine)) {
    try { kb += Number(/RssAnon:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0); } catch { /* it has ended */ }
  }
  return kb / 1024;
}

test('a new version carries a file of several gigabytes without holding it', async ({ page }) => {
  test.skip(process.platform !== 'linux', 'reads the memory from /proc');
  test.setTimeout(900000);
  const told: string[] = [];
  page.on('console', (message) => { if (/\[upload\].*big\.bin/.test(message.text())) told.push(message.text().slice(0, 220)); });
  await page.goto(`${BASE_URL}/#/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(({ to, size, yaml }) => {
    const user = { id: 'nobody', email: 'nobody@example.invalid', is_anonymous: false };
    const versions = [{ version: 'v0', created_at: 1 }];
    const w = window as any;
    const sizes: Record<string, number> = { 'rdf.yaml': yaml.length, 'big.bin': size, 'notes.txt': 5 };
    w.__made = { versions, commits: [] as any[], asked: {} as Record<string, any[]> };
    w.__hyphaStore.setState({
      isLoggedIn: true, isConnected: true, user,
      server: { config: { user, workspace: 'made-up' }, getService: async () => { throw new Error('made up: none'); } },
      artifactManager: {
        read: async ({ artifact_id }: any) => (artifact_id === 'bioimage-io/bioimage.io'
          ? { config: { permissions: {} } }
          : { id: artifact_id, type: 'generic', created_by: user.id, _permissions: { [user.id]: '*' }, config: { permissions: { [user.id]: '*' } }, staging: null, versions, manifest: { id: 'a-model', name: 'made up', type: 'generic', version: '1.0.0' } }),
        list_files: async ({ version, dir_path }: any) => (dir_path ? [] : Object.entries(version === 'stage' ? { ...sizes, ...(await (await fetch(`${to}/__stored`)).json()) } : sizes)
          .map(([name, bytes]) => ({ name, size: bytes, type: 'file', last_modified: 1 }))),
        list: async () => [],
        get_file: async ({ file_path, use_proxy, silent }: any) => {
          (w.__made.asked[file_path] ??= []).push([use_proxy, silent]);
          return `${to}/${file_path}`;
        },
        put_file: async ({ file_path }: any) => `${to}/${file_path}`,
        put_file_start_multipart: async ({ file_path, part_count }: any) => ({ upload_id: 'u', parts: Array.from({ length: part_count }, (_, i) => ({ part_number: i + 1, url: `${to}/${file_path}?at=${i * 16 * 1024 * 1024}` })) }),
        put_file_complete_multipart: async () => ({}),
        edit: async () => ({}),
        discard: async () => ({}),
        commit: async (how: any) => { versions.push({ version: how.version, created_at: 2 }); w.__made.commits.push(how); return {}; },
      },
    });
  }, { to: base, size: SIZE, yaml: YAML });

  await page.evaluate(() => { window.location.hash = '/edit/made-up%2Fa-model'; });
  await page.getByText('rdf.yaml', { exact: true }).first().click({ timeout: 60000 });
  await page.getByRole('button', { name: 'Advanced RDF Editor' }).first().click({ timeout: 60000 });
  await page.locator('.monaco-editor .view-lines').first().getByText('1.0.0').first().click({ timeout: 60000 });
  await page.keyboard.press('End');
  await page.keyboard.type('1');
  await page.getByRole('button', { name: 'Publish', exact: true }).click();

  const before = browserMemory();
  let most = before;
  const watch = setInterval(() => { most = Math.max(most, browserMemory()); }, 1000);
  const from = Date.now();
  try {
    await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
    const failure = page.locator('span.text-red-600');
    await expect.poll(async () => {
      // An error ends the wait. It says why, where a timeout says nothing.
      if (await failure.count()) throw new Error(`the page says: ${await failure.first().innerText()}`);
      return page.evaluate(() => (window as any).__made.commits.length);
    }, { timeout: Number(process.env.EDIT_SPEC_TIMEOUT || 800000), intervals: [1000] }).toBe(1);
  } finally {
    clearInterval(watch);
    if (seen.stored['big.bin'] !== SIZE) console.log(told.slice(-12).join('\n'));
    console.log(`${SIZE / MB} MB in ${Math.round((Date.now() - from) / 1000)} s, ${seen.reads.length} reads, memory ${Math.round(before)} MB before, ${Math.round(most)} MB at most`);
  }
  expect(await page.evaluate(() => (window as any).__made.commits[0].version)).toBe('1.0.01');
  expect(seen.stored['big.bin'], 'every byte arrived').toBe(SIZE);
  expect(seen.wrong, 'pieces with the wrong bytes').toBe(0);
  // What keeps the server alive that some storages stand behind: both ends named, 16 MB, one at a time.
  const lengths = seen.reads.map((range) => { const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? []; return Number(to) - Number(from) + 1; });
  expect(lengths.every((length) => length > 0 && length <= 16 * MB), 'every read is a small piece').toBe(true);
  expect(seen.mostOpen, 'reads at the same time').toBe(1);
  // Its bytes come from the storage and not through the server, those of a small file as ever. None is a download.
  const asked = await page.evaluate(() => (window as any).__made.asked as Record<string, any[]>);
  const kinds = (name: string) => Array.from(new Set(asked[name].map((how) => JSON.stringify(how))));
  expect(kinds('big.bin')).toEqual(['[false,true]']);
  expect(kinds('notes.txt')).toEqual(['[null,true]']);
  // It was 560 MB for 2.5 GB, and nearly as much for 200 MB.
  expect(most - before, 'memory the copy needed, in MB').toBeLessThan(Math.max(900, SIZE / MB / 2));
});
