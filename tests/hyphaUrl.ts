/**
 * The Hypha server the specs talk to. The same variable points the site at it, see src/config/hypha.ts,
 * so a dev server and the specs started with it use one server, for example one on this machine.
 */
export const HYPHA_URL = process.env.REACT_APP_HYPHA_SERVER_URL || 'https://hypha.aicell.io';
