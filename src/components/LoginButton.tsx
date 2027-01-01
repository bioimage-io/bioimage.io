import { useState, useEffect, useCallback, useRef } from 'react';
import { accountWasChosen, asksWhichAccount, endLogin, loginPageThatAsks, REDIRECT_PATH_KEY } from '../utils/endLogin';
import { useHyphaStore } from '../store/hyphaStore';
import { UserCircleIcon } from '@heroicons/react/24/outline';
import { RiLoginBoxLine } from 'react-icons/ri';
import { Link, useLocation } from 'react-router-dom';
import { useNavigate } from 'react-router-dom';
import { Spinner } from './Spinner';
import { HYPHA_SERVER_URL } from '../config/hypha';
import { getIsReviewer } from '../utils/roles';
import { REQUEST_LOGIN_EVENT } from '../utils/loginRequest';
import { truncateUserId, copyText } from '../utils/userId';
import { TRAINING_PAGE } from './training/trainingVocabulary';

interface User {
  email: string;
  roles?: string[];
  /** Provider-qualified id, e.g. `github|123` or `google-oauth2|456`. Shown in
   *  the dropdown because the same email can belong to different accounts. */
  id?: string;
}

interface LoginButtonProps {
  className?: string;
  /**
   * `menu` is the header's account menu: the user icon and its dropdown are
   * shown whether or not anyone is logged in, with Login at the top of the
   * dropdown for a visitor. Its pages (My BioEngine Workers, Train a model, API
   * Documentation) are open to everyone. "My BioEngine Workers" opens the
   * worker admin page; the general BioEngine page is reached from
   * Applications.
   *
   * `button`, the default, is the plain Login button that pages embed in their
   * own "log in to continue" prompts, where an icon would not read as an
   * action.
   */
  variant?: 'button' | 'menu';
}

interface LoginConfig {
  server_url: string;
  login_callback: (context: { login_url: string }) => void;
  /** Seconds, as a number. Without it the client waits for 60. Its types ask for a text by mistake. */
  login_timeout?: any;
}

/**
 * How long somebody has to log in. Choosing an account and proving it takes longer than the 60 seconds the
 * client waits by itself. The server ends a login after 180 seconds and says so, and this lets it do that first.
 */
const LOGIN_TIMEOUT_SECONDS = 200;

/**
 * The login that was started last, by any of these buttons. One before it, whose window was closed, ends with
 * a failure minutes later, and must not take away what this one has brought.
 */
let latestLogin: object | null = null;

/** Logging out here does not log anybody out of GitHub or Google, and these do not ask by themselves. */
const SAME_PROVIDER_NOTE = 'For another GitHub or Google account, log out there first.';

const serverUrl = HYPHA_SERVER_URL;

// Move token logic outside of component
const getSavedToken = () => {
  const token = localStorage.getItem("token");
  if (token) {
    const tokenExpiry = localStorage.getItem("tokenExpiry");
    if (tokenExpiry && new Date(tokenExpiry) > new Date()) {
      return token;
    }
  }
  return null;
};

// Exported so other components can tell "still auto-connecting from a saved
// login" (spinner is appropriate) apart from "never logged in, will never
// auto-connect" (show a login prompt immediately instead of spinning forever).
export const hasSavedToken = () => getSavedToken() !== null;

export default function LoginButton({ className = '', variant = 'button' }: LoginButtonProps) {
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [switchProblem, setSwitchProblem] = useState('');
  // The login page is open in a window. Whoever closed it can press Login again.
  const [hasLoginPage, setHasLoginPage] = useState(false);
  const ownLogin = useRef<object | null>(null);
  const [copiedUserId, setCopiedUserId] = useState(false);

  /**
   * Copy the full user id and confirm it only once the clipboard accepted it.
   * navigator.clipboard is absent on insecure origins, so a blind "Copied" would
   * sometimes be a lie.
   */
  const copyUserId = async (id: string) => {
    if (await copyText(id)) {
      setCopiedUserId(true);
      window.setTimeout(() => setCopiedUserId(false), 1500);
    }
  };

  const [isHighlighted, setIsHighlighted] = useState(false);
  const { user, connect, setUser, server, artifactManager, isConnecting, isConnected, connectionStatus, logout, pendingReviewCount, refreshPendingReviewCount } = useHyphaStore();
  // A page may have a Login button of its own. Whichever was used, the switch is no matter any more.
  useEffect(() => { setSwitchProblem(''); }, [user?.email]);
  const navigate = useNavigate();
  // Whether this user may open the /review page (collection admin) and, if so,
  // how many models are pending review (manifest.status === 'in-review',
  // excluding models in 'in-revision'). Drives the dropdown Review entry + badge.
  const [canAccessReview, setCanAccessReview] = useState(false);
  const location = useLocation(); // Get location
  const autoLoginAttemptedRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Add click outside handler to close dropdown
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const dropdown = document.getElementById('user-dropdown');
      if (dropdown && !dropdown.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Determine review-page access (collection admin) and, for admins, count the
  // models pending review. Staged manifests aren't keyword-indexed, so the
  // status lives only on each staged read — mirror ReviewArtifacts and read the
  // staged children individually, counting only 'in-review' (not 'in-revision').
  useEffect(() => {
    let cancelled = false;
    const loadReviewAccess = async () => {
      if (!artifactManager || !user) {
        if (!cancelled) setCanAccessReview(false);
        return;
      }
      try {
        const collection = await artifactManager.read({
          artifact_id: 'bioimage-io/bioimage.io',
          // Not a visit to the collection. This runs on every page.
          silent: true,
          _rkwargs: true,
        });
        const canReview = getIsReviewer(user, collection.config);
        if (cancelled) return;
        setCanAccessReview(canReview);
        // Count lives in the store (refreshPendingReviewCount) so the review page
        // can update this badge after an accept / send-to-revision.
        if (canReview) await refreshPendingReviewCount();
      } catch (err) {
        console.error('Error loading review access:', err);
        if (!cancelled) setCanAccessReview(false);
      }
    };
    loadReviewAccess();
    return () => { cancelled = true; };
  }, [artifactManager, user, server]);

  // Monitor for test button highlight state
  useEffect(() => {
    const checkHighlight = () => {
      const highlightElement = document.querySelector('[data-highlight-login="true"]');
      setIsHighlighted(!!highlightElement);
    };

    // Check on mount
    checkHighlight();

    // Listen for changes to detect when test button is hovered
    const observer = new MutationObserver(() => {
      checkHighlight();
    });

    // Start observing the entire document for attribute changes
    observer.observe(document.body, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-highlight-login']
    });

    return () => observer.disconnect();
  }, []);

  // Add logout handler
  const handleLogout = async () => {
    try {
      setSwitchProblem('');
      await endLogin(logout);
      setIsDropdownOpen(false);

      // Stay put on BioEngine/Colab pages instead of bouncing to the models
      // grid. Each of those pages already falls back to its own base route
      // (/bioengine, /colab) on its own if what it's showing can no longer be
      // resolved without auth (worker service gone, colab session gone).
      if (!location.pathname.startsWith('/bioengine') && !location.pathname.startsWith('/colab')) {
        navigate('/');
      }
    } catch (error) {
      console.error('Error during logout:', error);
    }
  };

  const beginLogin = (): object => {
    const attempt = {};
    latestLogin = attempt;
    ownLogin.current = attempt;
    setSwitchProblem('');
    setHasLoginPage(false);
    setIsLoggingIn(true);
    return attempt;
  };
  const finishLogin = (attempt: object) => {
    if (ownLogin.current !== attempt) return;
    setHasLoginPage(false);
    setIsLoggingIn(false);
  };

  /** Logs in on the page of Hypha, in the given window or in a new one. */
  const login = async (page?: Window) => {
    const config: LoginConfig = {
      server_url: serverUrl,
      login_callback: ({ login_url }) => {
        const url = asksWhichAccount() ? loginPageThatAsks(login_url) : login_url;
        if (page) page.location.href = url;
        else window.open(url);
        setHasLoginPage(true);
      },
      login_timeout: LOGIN_TIMEOUT_SECONDS,
    };

    try {
      // From the store, because a logout just before this has given it a new one.
      const { client } = useHyphaStore.getState();
      if (!client) {
        throw new Error('Hypha client is not initialized');
      }
      const token = await client.login(config);
      accountWasChosen();
      localStorage.setItem("token", token);
      localStorage.setItem("tokenExpiry", new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString());
      return token;
    } catch (error) {
      console.error('Login failed:', error);
      return null;
    }
  };

  const handleLogin = useCallback(async () => {
    // Only short-circuit when genuinely logged in. A live socket alone is not
    // enough: after a reconnect the session can be connected ANONYMOUSLY (no
    // authenticated user), and in that state the user still needs Login to run
    // the real auth flow. Gating on user?.email avoids a dead button that only
    // a page refresh could revive.
    if (isConnected && server && user?.email) {
      return;
    }

    // Store the intended path BEFORE initiating login
    // Use location.pathname for BrowserRouter or location.hash for HashRouter
    // Assuming HashRouter based on snippet's use of location.hash
    const currentPath = location.pathname !== '/' ? location.pathname + location.search + location.hash : null;
    if (currentPath) {
      sessionStorage.setItem(REDIRECT_PATH_KEY, currentPath);
      console.log(`[LoginButton] Stored redirect path: ${currentPath}`);
    }

    const attempt = beginLogin();

    try {
      let token = getSavedToken();

      if (!token) {
        token = await login();
        if (!token) {
          throw new Error('Failed to obtain token');
        }
        latestLogin = attempt;
      }
      // Remove method_timeout, let store handle defaults or configuration
      await connect({
        server_url: serverUrl,
        token: token,
        method_timeout: 300
      });

      // Redirect after successful connect (check server/user state from store)
      // The useEffect hook below handles redirection based on `server` state change.

    } catch (error) {
      console.error("Error during login:", error);
      if (latestLogin !== attempt) return;
      localStorage.removeItem("token");
      localStorage.removeItem("tokenExpiry");
      sessionStorage.removeItem(REDIRECT_PATH_KEY); // Clear on error too
    } finally {
      finishLogin(attempt);
    }
    // Update dependencies: include location and connect
  }, [connect, location.pathname, location.search, location.hash, navigate, login, isConnected, server, user?.email]);


  /** Log out, and log in with another account, in one press. */
  const handleSwitchAccount = async () => {
    // Opened by the press itself. After any waiting the browser would take it for an unwanted pop-up.
    const page = window.open('', '_blank');
    if (!page) {
      setSwitchProblem('Allow pop-ups for this site to log in with another account.');
      return;
    }
    const attempt = beginLogin();
    setIsDropdownOpen(false);
    try {
      await endLogin(logout);
      const token = await login(page);
      if (!token) throw new Error('Failed to obtain token');
      latestLogin = attempt;
      await connect({ server_url: serverUrl, token, method_timeout: 300 });
    } catch (error) {
      console.error('Could not switch the account:', error);
      page.close();
      if (latestLogin !== attempt) return;
      localStorage.removeItem('token');
      localStorage.removeItem('tokenExpiry');
      setSwitchProblem('You are logged out. The login with another account did not go through.');
      setIsDropdownOpen(true);
    } finally {
      finishLogin(attempt);
    }
  };

  // Let any page ask for the login flow without reaching into this component.
  // Used by screens that would otherwise have to tell the user to go and find
  // this button, e.g. a shared BioEngine dashboard link opened while logged out.
  useEffect(() => {
    // The header mounts two of these (desktop and mobile), and a page may embed
    // more, so every instance hears the same request. Only the first one acts:
    // two would each start the provider login and open two windows.
    const onRequest = (event: Event) => {
      const marked = event as Event & { loginHandled?: boolean };
      if (marked.loginHandled) return;
      marked.loginHandled = true;
      void handleLogin();
    };
    window.addEventListener(REQUEST_LOGIN_EVENT, onRequest);
    return () => window.removeEventListener(REQUEST_LOGIN_EVENT, onRequest);
  }, [handleLogin]);

  // Auto-login on component mount if token exists and not connected/connecting
  useEffect(() => {
    // Tell the store the saved login has been dealt with, so a page waiting on
    // it (see `autoLoginPending`) moves on. Only ever true -> false.
    const settle = () => {
      if (useHyphaStore.getState().autoLoginPending) {
        useHyphaStore.getState().setAutoLoginPending(false);
      }
    };
    const autoLogin = async () => {
      // This is for a saved login when the page loads. Once there has been a
      // connection, a break is the store's to repair: an attempt from here
      // would fail in the middle of it and delete the login.
      if (isConnected || useHyphaStore.getState().connectionStatus === 'reconnecting') {
        autoLoginAttemptedRef.current = true;
        settle();
        return;
      }
      if (autoLoginAttemptedRef.current) {
        return;
      }
      const token = getSavedToken();
      // Nothing to try, or a connection that got there first: no attempt will
      // follow, so nobody should wait for one.
      if (!token) settle();
      // Only attempt auto-login if we have a token and are not already connected or connecting
      if (token && !isConnecting) {
        autoLoginAttemptedRef.current = true;
        setIsLoggingIn(true); // Show visual feedback
        try {
          await connect({
            server_url: serverUrl,
            token: token,
            method_timeout: 300
          });
          // Redirection is handled by the effect watching `server` state below.
        } catch (error) {
          console.error("Auto-login failed:", error);
          // Clear invalid token
          localStorage.removeItem("token");
          localStorage.removeItem("tokenExpiry");
          sessionStorage.removeItem(REDIRECT_PATH_KEY); // Clear redirect path on error
        } finally {
          setIsLoggingIn(false);
          // AFTER the token is removed, so the page that reads this flag sees
          // a visitor, not a login still in progress.
          settle();
        }
      }
    };

    autoLogin();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connect, isConnected, isConnecting]); // Dependencies for auto-login trigger

  // Effect to set user when server connection is established and handle redirection
  useEffect(() => {
    if (server && server.config.user) {
      setUser(server.config.user);
      console.log("Logged in as:", server.config.user);

      // Redirect after successful login/connect (both manual and auto)
      const redirectPath = sessionStorage.getItem(REDIRECT_PATH_KEY);
      if (redirectPath) {
        console.log(`[LoginButton] Redirecting to stored path: ${redirectPath}`);
        sessionStorage.removeItem(REDIRECT_PATH_KEY);
        navigate(redirectPath); // Use the stored full path
      }
    }
  }, [server, setUser, navigate]); // Dependencies: server determines user state and triggers redirection check


  // Coarse connection health, shown as a colored dot in the account menu.
  // Green = live, amber = a reconnect is in flight, red = the socket died.
  const connMeta = {
    connected: { dot: 'bg-green-500', label: 'Connected', pulse: false },
    reconnecting: { dot: 'bg-amber-500', label: 'Reconnecting...', pulse: true },
    disconnected: { dot: 'bg-red-500', label: 'Connection lost', pulse: false },
  }[connectionStatus] ?? { dot: 'bg-gray-400', label: 'Connected', pulse: false };
  const isLoggedIn = !!user?.email;
  // A visitor has no session to be unhealthy, so the dot and the Reconnect
  // entry are for a logged-in user only.
  const showConnectionIssue = isLoggedIn && connectionStatus !== 'connected';

  // Models awaiting review, surfaced on the closed avatar so a reviewer sees
  // the backlog without opening the account menu. Non-reviewers never get a
  // count they could act on, so the badge is gated on canAccessReview too.
  const reviewCount = canAccessReview ? pendingReviewCount : 0;
  // The annotate page has its own compact floating header (round 34b): a red
  // pill fighting for attention there reads as an annotation alert, not a
  // review backlog, so the badge is suppressed on that route. The count stays
  // available in the account menu once opened.
  const isAnnotatePage = location.pathname.startsWith('/colab/annotate');
  // The connection dot already owns the top-right corner and wins outright: two
  // red markers on a 24px avatar read as noise, and while the socket is down the
  // store cannot refresh the count anyway, so it would be showing a stale number
  // next to the very indicator saying the data is stale. The count stays in the
  // accessible name and the tooltip, and the visible badge returns once the
  // connection recovers.
  const showReviewBadge = reviewCount > 0 && !showConnectionIssue && !isAnnotatePage;
  const reviewLabel = reviewCount > 0
    ? `${reviewCount} model${reviewCount === 1 ? '' : 's'} awaiting review`
    : null;
  const avatarLabel = ['User profile menu', isLoggedIn ? null : 'not logged in', showConnectionIssue ? connMeta.label : null, reviewLabel]
    .filter(Boolean)
    .join(', ');
  const avatarTitle = [showConnectionIssue ? connMeta.label : null, reviewLabel]
    .filter(Boolean)
    .join(', ') || undefined;

  // Manual retry from the account menu. Uses reconnect() (the cached-token
  // connect) rather than attemptReconnect() so a user click always forces an
  // attempt without the auto-path's cooldown or logout-on-failure. reconnect()
  // leaves the status at 'reconnecting' if the connect throws, so reflect the
  // failure here.
  //
  // If the cached token is missing or expired, reconnect() has nothing to
  // reconnect with and just logs the user out. Go straight to the interactive
  // login flow instead, since that's the only way to obtain a fresh token.
  const handleReconnect = async () => {
    if (connectionStatus === 'reconnecting') return;
    if (!getSavedToken()) {
      await handleLogin();
      return;
    }
    try {
      await useHyphaStore.getState().reconnect();
    } catch (err) {
      console.error('Manual reconnect failed:', err);
      useHyphaStore.getState().setConnectionStatus('disconnected');
    }
  };

  return (
    <div className={className}>
      {isLoggedIn || variant === 'menu' ? (
        <div className="relative">
          <button
            ref={buttonRef}
            onClick={() => setIsDropdownOpen(!isDropdownOpen)}
            // In the header the icon sits beside the Upload and Artifacts
            // buttons, so it takes their box: the same padding, border and
            // radius around a 24px icon gives the same 42px height.
            className={`relative text-gray-700 hover:text-gray-900 focus:outline-none transition-all duration-300 ${
              variant === 'menu'
                ? 'flex items-center justify-center p-2 rounded-xl bg-white/80 hover:bg-white/95 hover:text-blue-600 backdrop-blur-sm border border-blue-200/50 hover:border-blue-300/60 hover:shadow-lg'
                : 'rounded-full'
            } ${
              !isLoggedIn && isHighlighted ? 'ring-2 ring-blue-500 ring-offset-2 text-blue-700 scale-110' : ''
            }`}
            aria-label={avatarLabel}
            title={!isLoggedIn && isHighlighted ? 'Log in to test run models' : avatarTitle}
          >
            {isLoggingIn && !isLoggedIn ? (
              <Spinner className="h-6 w-6" />
            ) : (
              <UserCircleIcon className="h-6 w-6" />
            )}
            {/* Pending-review count. Same red pill as the dropdown entry, sized
                down for the avatar and ringed so it stays legible over the icon. */}
            {showReviewBadge && (
              <span
                data-testid="pending-review-badge"
                className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center min-w-[1rem] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold leading-none ring-2 ring-white"
                aria-hidden="true"
              >
                {reviewCount > 99 ? '99+' : reviewCount}
              </span>
            )}
            {/* Only mark the avatar when something is wrong (amber/red); a
                healthy connection stays unmarked to avoid clutter. */}
            {showConnectionIssue && (
              <span
                className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${connMeta.dot} ${connMeta.pulse ? 'motion-safe:animate-pulse' : ''}`}
                aria-hidden="true"
              />
            )}
          </button>

          {/* Dropdown Menu */}
          {isDropdownOpen && (
            // In the menu of a phone the icon is the last entry, and the header does not scroll. So it opens upwards.
            <div id="user-dropdown" className={`absolute right-0 mt-2 w-48 bg-white rounded-md shadow-lg py-1 z-999 border border-gray-200 ${variant === 'menu' ? 'max-lg:left-0 max-lg:right-auto max-lg:bottom-full max-lg:mt-0 max-lg:mb-2' : ''}`}>
              {/* The top of the menu: who you are, or the way to become someone. */}
              {!isLoggedIn || !user ? (
                <div className="px-3 py-2 border-b border-gray-200">
                  <button
                    onClick={() => {
                      setIsDropdownOpen(false);
                      void handleLogin();
                    }}
                    disabled={isLoggingIn && !hasLoginPage}
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
                  >
                    {isLoggingIn ? (
                      <>
                        <Spinner className="h-4 w-4" />
                        {hasLoginPage ? 'Log in again' : 'Logging in...'}
                      </>
                    ) : (
                      <>
                        <RiLoginBoxLine size={16} />
                        Login
                      </>
                    )}
                  </button>
                  {switchProblem && <p role="alert" className="mt-1.5 text-xs text-red-600">{switchProblem}</p>}
                  {asksWhichAccount() && <p className="mt-1.5 text-xs text-gray-500">{SAME_PROVIDER_NOTE}</p>}
                </div>
              ) : (
              <div className="px-4 py-2 border-b border-gray-200">
                <div className="text-sm text-gray-700 truncate">{user.email}</div>
                {/* The user id, not just the email. The same address can map to
                    different accounts depending on the sign-in provider, and the
                    id is the only thing that distinguishes them. A contributor
                    lost access to his own models this way: they were owned by his
                    GitHub identity while he was signed in through Google, with
                    the same email shown either way and nothing on screen to say
                    so. Truncated because the ids are long, copyable in full
                    because support questions need the exact string. */}
                {user.id && (
                  <button
                    type="button"
                    onClick={() => copyUserId(user.id)}
                    title={copiedUserId ? 'Copied' : `${user.id} (click to copy)`}
                    aria-label={`User ID ${user.id}. Click to copy.`}
                    className="mt-0.5 block w-full text-left font-mono text-[11px] text-gray-400 hover:text-gray-600 truncate transition-colors"
                  >
                    {copiedUserId ? 'Copied' : truncateUserId(user.id)}
                  </button>
                )}
                <div className="mt-1 flex items-center gap-1.5">
                  <span
                    className={`inline-block h-2 w-2 rounded-full flex-shrink-0 ${connMeta.dot} ${connMeta.pulse ? 'motion-safe:animate-pulse' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="text-xs text-gray-500">{connMeta.label}</span>
                </div>
              </div>
              )}
              {user?.roles?.includes('admin') && (
                <Link
                  to="/admin"
                  className="block px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                  onClick={() => setIsDropdownOpen(false)}
                >
                  Admin Dashboard
                </Link>
              )}
              {/* No "My Artifacts" entry: the header's Artifacts button is the
                  one way in. */}
              {isLoggedIn && canAccessReview && (
                <Link
                  to="/review"
                  className="flex items-center justify-between px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                  onClick={() => setIsDropdownOpen(false)}
                >
                  <span>Review</span>
                  {pendingReviewCount > 0 && (
                    <span className="ml-2 inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-red-600 text-white text-xs font-semibold leading-none">
                      {pendingReviewCount}
                    </span>
                  )}
                </Link>
              )}

              {/* The account menu is about the user's own things, so this is
                  THEIR workers. The general BioEngine page stays reachable from
                  Applications. App scrolls to the top when the route changes,
                  which it does not when this page is open already. */}
              <Link
                to="/bioengine/worker-admin"
                className="block px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                onClick={() => {
                  setIsDropdownOpen(false);
                  window.scrollTo(0, 0);
                }}
              >
                My BioEngine Workers
              </Link>

              {/* ONE entry for the whole workflow. The dataset and annotation
                  page is where training starts, so the entry opens it, under
                  the name the page itself carries. */}
              <Link
                to="/colab"
                className="block px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                onClick={() => setIsDropdownOpen(false)}
              >
                {TRAINING_PAGE}
              </Link>

              {/* Add API Documentation link */}
              <Link
                to="/api"
                className="block px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                onClick={() => setIsDropdownOpen(false)}
              >
                API Documentation
              </Link>
              
              {isLoggedIn && (
                <div className="border-t border-gray-200">
                  <button
                    onClick={() => { void handleSwitchAccount(); }}
                    // Marks what ends the login, for a page that has something to ask before that.
                    data-ends-login
                    className="block w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                  >
                    Switch account
                    <span className="mt-0.5 block text-xs text-gray-500">{SAME_PROVIDER_NOTE}</span>
                  </button>
                  {switchProblem && <p role="alert" className="px-4 pb-2 text-xs text-red-600">{switchProblem}</p>}
                  <button
                    onClick={handleLogout}
                    data-ends-login
                    className="block w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                  >
                    Logout
                  </button>
                </div>
              )}

              {/* Manual recovery, only while the connection is not healthy. */}
              {showConnectionIssue && (
                <button
                  onClick={handleReconnect}
                  disabled={connectionStatus === 'reconnecting'}
                  className="flex w-full items-center gap-2 border-t border-gray-200 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {connectionStatus === 'reconnecting' ? (
                    <>
                      <Spinner className="h-4 w-4" />
                      Reconnecting...
                    </>
                  ) : (
                    'Reconnect'
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
        <button 
          ref={buttonRef}
          onClick={handleLogin} 
          disabled={isLoggingIn && !hasLoginPage}
          className={`text-gray-700 hover:text-gray-900 px-4 py-2 rounded-md hover:bg-gray-50 flex items-center disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-300 ${
            isHighlighted 
              ? 'ring-2 ring-blue-500 ring-offset-2 bg-blue-50 text-blue-700 hover:text-blue-800 scale-105 shadow-lg' 
              : ''
          }`}
          title={isHighlighted ? "Log in to test run models" : ""}
        >
          {isLoggingIn ? (
            <>
              <Spinner className="w-4 h-4 mr-2" />
              {hasLoginPage ? 'Log in again' : 'Logging in...'}
            </>
          ) : (
            <>
              <RiLoginBoxLine className="mr-2" size={18} />
              Login
            </>
          )}
        </button>
        {switchProblem && <p role="alert" className="mt-1.5 max-w-xs text-xs text-red-600">{switchProblem}</p>}
        </>
      )}
    </div>
  );
}