// The production build: `react-scripts build` with one webpack option switched off.
//
// WHY. webpack 5.95 and later try to leave out the small function that wraps the entry module
// (`optimization.avoidEntryIife`, on by default for production). To rename clashing variables it
// searches the whole syntax tree of that module once for every use of every top-level name. Almost
// all of this site is one such module, about 4 MB when minified, so that single step took most of a
// 10 to 20 minute build. Switched off, the bundle keeps the wrapper and the step does not run.
//
// webpack 5.113 replaced that search with a fast one. Once the installed webpack is that new, this file
// can go and `build` in package.json can call `react-scripts build` again.
//
// HOW. react-scripts has no setting for webpack options. This file starts the normal `react-scripts
// build` and preloads itself into it, where it changes the webpack configuration in memory. Nothing
// under node_modules is edited, and `pnpm start` and the tests do not come through here.
const path = require('path');

const REACT_SCRIPTS_BUILD = path.join('react-scripts', 'scripts', 'build.js');

if (require.main === module) {
  // Through the launcher in node_modules/.bin, not `node .../build.js`: pnpm's launcher sets the
  // NODE_PATH that ESLint needs to find `eslint-config-react-app`.
  const { spawnSync } = require('child_process');
  const launcher = path.join(__dirname, '..', 'node_modules', '.bin', 'react-scripts');
  const preload = `--require ${JSON.stringify(__filename)}`;
  const { status, error } = spawnSync(`"${launcher}" build`, {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} ${preload}`.trim() },
  });
  if (error) throw error;
  process.exit(status === null ? 1 : status);
} else if ((process.argv[1] || '').endsWith(REACT_SCRIPTS_BUILD)) {
  // The same order as react-scripts/scripts/build.js: these two variables, then the .env files, then
  // the webpack configuration. Loaded before the .env files, the configuration would miss a
  // PUBLIC_URL or BUILD_PATH that is set in one of them.
  process.env.BABEL_ENV = 'production';
  process.env.NODE_ENV = 'production';
  const { createRequire } = require('module');
  const fromBuild = createRequire(process.argv[1]);
  fromBuild('../config/env');
  const configFile = fromBuild.resolve('../config/webpack.config');
  const createConfig = fromBuild(configFile);
  require.cache[configFile].exports = (...args) => {
    const config = createConfig(...args);
    config.optimization.avoidEntryIife = false;
    console.log('scripts/build.js: webpack avoidEntryIife is off for this build.');
    return config;
  };
}
