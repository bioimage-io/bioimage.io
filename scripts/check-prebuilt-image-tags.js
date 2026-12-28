#!/usr/bin/env node
/**
 * Fail when the prebuilt image tag hardcoded in the worker setup wizard is no
 * longer the newest tag published on GHCR.
 *
 * The wizard cannot look this up itself: ghcr.io answers the tag list fine but
 * sends no Access-Control-Allow-Origin, so a browser fetch from bioimage.io is
 * blocked. The constant therefore has to be carried in the source, and a carried
 * version rots with nothing attached to say so — the wizard would go on quietly
 * offering an old image to every new worker. This turns that into a failure
 * someone can actually see.
 *
 *   node scripts/check-prebuilt-image-tags.js
 *
 * The same tag is also written out longhand in the served skill docs, where it
 * rots the same way and is read by agents rather than by the wizard. So the
 * check has two arms: the constant must be the newest published tag, and every
 * other copy of that image reference in the tree must agree with the constant.
 * A guard that covers one of three copies leaves the other two to rot silently,
 * which is the failure this script exists to end.
 *
 *   node scripts/check-prebuilt-image-tags.js
 *
 * Exit 0 = the constant is the newest published tag and every copy agrees.
 * Exit 1 = it is behind, names a tag that does not exist, or a copy disagrees.
 * Exit 2 = the check itself could not run, which is deliberately NOT a pass.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const GUIDE = path.join(ROOT, 'src', 'components', 'bioengine', 'BioEngineGuide.tsx');

// image repo -> the constant in the guide that pins its tag
const PINS = [
  { repo: 'aicell-lab/model-runner', constant: 'PREBUILT_MODEL_RUNNER_VERSION' },
  { repo: 'aicell-lab/bioengine-worker', constant: 'DEFAULT_IMAGE_VERSION' },
];

// ghcr.io paginates `tags/list` over DIGESTS, most of which carry no tag, so a
// short page drops tagged versions out of the middle rather than off the end.
// Measured 2026-11-06 on aicell-lab/bioengine-worker: no `n` and `n=100` both
// returned 100 tags whose newest release was 0.6.14, while n=1000 returned 260
// and found 0.16.92. Asking for one page this large is why the check can speak
// about a repo with 260 tags at all.
//
// This went unnoticed because the only pin here was aicell-lab/model-runner,
// which has 3 tags in total. The one repo the check covered is the one repo
// where truncation cannot show up.
const PAGE_SIZE = 1000;

// Where a longhand `ghcr.io/<repo>:<tag>` may appear. Deliberately a short
// explicit list rather than a whole-tree walk: build output and node_modules
// carry compiled copies of these same strings, and failing on those would make
// the check depend on whether someone had run a build.
const COPY_ROOTS = [
  path.join(ROOT, 'public', 'skills'),
  path.join(ROOT, 'src'),
];
const COPY_EXTENSIONS = ['.md', '.tsx', '.ts', '.js', '.json', '.yml', '.yaml'];

/** Every file under `dir` whose extension is one we scan. */
function walk(dir) {
  let out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(walk(full));
    else if (COPY_EXTENSIONS.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

/**
 * Longhand `ghcr.io/<repo>:<tag>` references whose tag is a literal version.
 * `${...}` interpolations are skipped on purpose: those derive from the
 * constant, so they cannot disagree with it.
 */
function copiesOf(repo) {
  const pattern = new RegExp(`ghcr\\.io/${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:([\\w.\\-]+)`, 'g');
  const found = [];
  for (const root of COPY_ROOTS) {
    for (const file of walk(root)) {
      const text = fs.readFileSync(file, 'utf8');
      let match;
      while ((match = pattern.exec(text)) !== null) {
        found.push({ file: path.relative(ROOT, file), tag: match[1] });
      }
    }
  }
  return found;
}

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'bioimage.io-tag-check', ...headers } }, res => {
        let body = '';
        res.on('data', chunk => (body += chunk));
        res.on('end', () =>
          res.statusCode === 200
            ? resolve(body)
            : reject(new Error(`${url} -> HTTP ${res.statusCode}`)),
        );
      })
      .on('error', reject);
  });
}

async function publishedTags(repo) {
  const scope = encodeURIComponent(`repository:${repo}:pull`);
  const { token } = JSON.parse(await get(`https://ghcr.io/token?scope=${scope}&service=ghcr.io`));
  const { tags } = JSON.parse(
    await get(`https://ghcr.io/v2/${repo}/tags/list?n=${PAGE_SIZE}`, {
      Authorization: `Bearer ${token}`,
    }),
  );
  const list = tags || [];
  // A page that comes back exactly full is indistinguishable from a page that
  // was cut off, and a truncated list is not a smaller true answer: it can hide
  // the newest tag entirely and bless an old pin as current. Refuse to judge.
  if (list.length >= PAGE_SIZE) {
    throw new Error(
      `tag list came back full at ${list.length} (n=${PAGE_SIZE}), so it may be truncated ` +
        `and cannot be compared against -- raise PAGE_SIZE or paginate with Link headers`,
    );
  }
  return list;
}

// Numeric-segment compare, so 2.10.6 sorts above 2.8.0 rather than below it as
// a string compare would. Pre-release tags (2.11.0-dev1) are ignored: they are
// not what the wizard should offer.
const parts = v => v.split('.').map(Number);
function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

(async () => {
  let source;
  try {
    source = fs.readFileSync(GUIDE, 'utf8');
  } catch (err) {
    console.error(`cannot read ${GUIDE}: ${err.message}`);
    process.exit(2);
  }

  let failed = false;
  for (const { repo, constant } of PINS) {
    const match = source.match(new RegExp(`${constant}\\s*=\\s*['"]([^'"]+)['"]`));
    if (!match) {
      console.error(`FAIL  ${constant} not found in BioEngineGuide.tsx`);
      failed = true;
      continue;
    }
    const pinned = match[1];

    let tags;
    try {
      tags = await publishedTags(repo);
    } catch (err) {
      // Deliberately does not name a cause. The truncation guard throws here
      // too, and GHCR had answered perfectly well in that case -- saying "could
      // not reach GHCR" would send the reader to look at the network.
      console.error(`SKIP  ${repo}: no verdict (${err.message})`);
      process.exit(2);
    }

    const releases = tags.filter(t => /^\d+(\.\d+)*$/.test(t));
    const latest = releases.sort((a, b) => (newer(a, b) ? -1 : 1))[0];

    if (!tags.includes(pinned)) {
      console.error(`FAIL  ${constant}='${pinned}' is not published. Tags: ${tags.join(', ')}`);
      failed = true;
    } else if (latest && newer(latest, pinned)) {
      console.error(`FAIL  ${constant}='${pinned}' is behind '${latest}' on ghcr.io/${repo}`);
      failed = true;
    } else {
      console.log(`ok    ${constant}='${pinned}' is the newest tag on ghcr.io/${repo}`);
    }

    // Second arm: every longhand copy of the image must name the same tag the
    // constant does. This is checked even when the constant itself is behind,
    // so one run reports every place that needs editing rather than one.
    const stale = copiesOf(repo).filter(copy => copy.tag !== pinned);
    if (stale.length > 0) {
      for (const copy of stale) {
        console.error(`FAIL  ${copy.file} names ghcr.io/${repo}:${copy.tag}, but ${constant}='${pinned}'`);
      }
      failed = true;
    } else {
      console.log(`ok    every longhand ghcr.io/${repo} reference agrees with ${constant}`);
    }
  }

  process.exit(failed ? 1 : 0);
})();
