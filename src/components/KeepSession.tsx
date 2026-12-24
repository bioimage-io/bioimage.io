import React, { useEffect } from 'react';
import { useHyphaStore } from '../store/hyphaStore';
import { holdSession } from '../utils/sessionHold';

/**
 * For a page with work on it that a sign-out would take away.
 *
 * A broken connection signs an idle page out within seconds. While this is
 * mounted the site keeps trying instead, the page stays as it is, and it says
 * "Reconnecting...". A logout by the user still ends the session at once.
 */
const KeepSession: React.FC = () => {
  const { server, isLoggedIn, connectionStatus } = useHyphaStore();
  useEffect(() => (isLoggedIn ? holdSession() : undefined), [isLoggedIn]);
  if (!server || connectionStatus !== 'reconnecting') return null;
  return (
    <div
      role="status"
      data-testid="reconnecting"
      // Above an open dialog too, and in view however far the page is scrolled.
      className="fixed left-1/2 top-20 z-[60] -translate-x-1/2 rounded-full border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 shadow-md"
    >
      Reconnecting...
    </div>
  );
};

export default KeepSession;
