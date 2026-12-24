/**
 * Single source of truth for the community collection's published config.
 *
 * Community partners are added by pull request to the collection repository.
 * Nothing copies a merged partner into the Hypha record the website used to
 * read, so a newly accepted partner could sit in the collection for as long as
 * nobody noticed and never appear on the site. The collection publishes the
 * same config to GitHub Pages on every merge, which is why that copy is the
 * source now and the Hypha record is the fallback.
 *
 * Override via REACT_APP_COLLECTION_CONFIG_URL at build time, the same way
 * REACT_APP_HYPHA_SERVER_URL overrides the Hypha endpoint. Always import this
 * constant instead of writing the URL out again.
 */
export const COLLECTION_CONFIG_URL =
  process.env.REACT_APP_COLLECTION_CONFIG_URL ||
  'https://bioimage-io.github.io/collection/bioimageio_collection_config.json';

/**
 * Where the partner list sits inside that document, as a path rather than a
 * chain of property accesses, so the one place that reads it and the tests that
 * assert it cannot drift apart.
 */
export const COLLECTION_PARTNERS_PATH = ['collection_template', 'config', 'partners'] as const;
