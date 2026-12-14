import { defineConfig } from '@playwright/test';

/**
 * The DAILY suite: black-box checks against the live production site.
 *
 *   E2E_BASE_URL=https://bioimage.io npx playwright test -c playwright.daily.config.ts
 *
 * Separate from playwright.config.ts on purpose. That one drives a dev server and its specs
 * may use the `__hyphaStore` test seam, which is compiled out of a production build, so those
 * specs cannot run here at all. These run against whatever is deployed and use nothing a real
 * visitor does not have.
 *
 * Why production and not a local build: this suite exists to catch breakage that arrives from
 * OUTSIDE this repository, from Hypha, from the BioEngine, or from a deploy. A local build
 * cannot see any of that.
 *
 * SIDE EFFECTS. Most of these are read-only page checks. The ones that write act only on
 * drafts in the `bioimage-io/edit-tests` collection, and never on a published artifact or its
 * test report: a failed run must not lower a public score, because the model grid is ordered
 * by it. At most two GPU jobs per run. Every spec that creates anything removes it in
 * `finally`.
 *
 * Timeouts are generous because the target is a real site doing real work over a real network,
 * where a 30 s default produces failures that say nothing about the site.
 */
// The helpers read the target through `tests/baseUrl.ts`, whose default is a LOCAL dev server.
// Defaulting the variable HERE, in the config that defines this suite, is what stops a forgotten
// environment variable from quietly pointing the daily checks somewhere local: against a dev
// server that happened to be up they would pass and say nothing at all about what is deployed.
process.env.E2E_BASE_URL = process.env.E2E_BASE_URL || 'https://bioimage.io';

export default defineConfig({
  testDir: './tests/daily',
  // No globalSetup. The one in playwright.config.ts verifies that the base URL is served by
  // THIS checkout, which is true of a dev server and false of production by design: nothing
  // local serves bioimage.io. It already downgrades to a warning for a remote URL, so running
  // it here would add a warning and no check.
  timeout: 120000,
  expect: { timeout: 20000 },
  // One at a time. These share a GPU budget and a real backend, and a parallel run would both
  // exceed the budget and make a failure impossible to attribute.
  workers: 1,
  fullyParallel: false,
  // A flake against a live site is information, so it is reported rather than retried away.
  retries: 0,
  reporter: [['line'], ['json', { outputFile: 'test-results/daily-report.json' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL || 'https://bioimage.io',
    headless: true,
    // No usable GPU for headless Chromium on the machines this runs on. Service workers are
    // left ALONE here, unlike the dev suite: the production site registers one and a visitor
    // gets it, so blocking it would test something nobody experiences.
    launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
    actionTimeout: 30000,
    navigationTimeout: 60000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
