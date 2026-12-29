/**
 * Loads the text editor's program, and tries again when a part of it is lost on the way.
 *
 * `@monaco-editor/react` asks for it once. When one file was lost it showed "Loading..." for good,
 * and only a reload of the page helped, which also threw away what had been typed. It does use an
 * editor that is there already, so this brings it in first.
 */
export const MONACO_URL = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.43.0/min/vs';

/** How long to wait before each further try. A network that changes is back within a moment. */
export const RETRY_AFTER_MS = [500, 1500, 4000];

const isThere = (): boolean => !!(window as any).monaco?.editor;

/**
 * How many tries were given up on because they took too long.
 *
 * The browser joins a second request for the same address to the one that is out, and when that one
 * hangs nothing would be sent. So each such try is followed by one with addresses of its own. A line
 * that is only slow then fetches the program twice. The two cannot be told apart from here, and
 * without this a request that hangs leaves no way out but a reload.
 */
let unanswered = 0;
const freshArgument = (): string => (unanswered ? `again=${unanswered}` : '');

/** The editor's own loader of modules. A script that failed has to be asked for by a new element. */
const loaderScript = (): Promise<void> => {
  if ((window as any).require?.config) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${MONACO_URL}/loader.js${freshArgument() && `?${freshArgument()}`}`;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('the loader of the text editor was not delivered'));
    };
    document.body.appendChild(script);
  });
};

/** The longest wait for one try. A slow line needs its time, but a request may also never be answered. */
export const GIVE_UP_AFTER_MS = 60000;

const NO_ANSWER = 'the text editor did not arrive in time';

/**
 * Rejects as soon as any file of the editor is lost.
 *
 * Its loader reports some losses and only logs others, those of its style sheet and of its texts, and
 * then waits for ever. The browser tells of every one, at the element that asked for the file.
 */
const anyFileLost = () => {
  let stop = () => {};
  const lost = new Promise<never>((_resolve, reject) => {
    const listener = (event: Event) => {
      const element = event.target as HTMLScriptElement & HTMLLinkElement;
      const address = element?.src || element?.href;
      if (typeof address !== 'string' || !address.startsWith(MONACO_URL)) return;
      // Left there, a style sheet that failed is taken for one that is loaded at the next try.
      element.remove();
      reject(new Error(`${address} was not delivered`));
    };
    window.addEventListener('error', listener, true);
    const timer = setTimeout(() => reject(new Error(NO_ANSWER)), GIVE_UP_AFTER_MS);
    stop = () => {
      window.removeEventListener('error', listener, true);
      clearTimeout(timer);
    };
  });
  return { lost, stop };
};

const modules = (): Promise<void> => {
  const { require } = window as any;
  if (unanswered) {
    // The loader takes a style sheet for loaded as soon as its element is there, also when its request
    // hangs, and the editor would come up as a heap of text. Not done before this try is really made:
    // the last one may still end well, and its styles belong to it.
    document.querySelectorAll(`link[href^="${MONACO_URL}"]`).forEach((sheet) => sheet.remove());
  }
  // It remembers a file that failed and would not ask for it again.
  require.reset();
  require.config({ paths: { vs: MONACO_URL }, urlArgs: freshArgument() });
  return new Promise((resolve, reject) => {
    require(['vs/editor/editor.main'], () => {
      // The editor cuts the address of its workers, which check JSON and other files, out of one that
      // must not end in an argument.
      require.config({ urlArgs: '' });
      resolve();
    }, reject);
  });
};

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

const load = async (): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    const { lost, stop } = anyFileLost();
    try {
      await Promise.race([loaderScript().then(modules), lost]);
      return;
    } catch (error) {
      console.warn(`Loading the text editor failed, try ${attempt + 1}:`, error);
      const noAnswer = (error as Error)?.message === NO_ANSWER;
      if (noAnswer) unanswered += 1;
      // After a wait that long the person is asked. What still arrives is there for the next try.
      if (attempt === RETRY_AFTER_MS.length || noAnswer) throw error;
      await wait(RETRY_AFTER_MS[attempt]);
    } finally {
      stop();
    }
  }
};

let running: Promise<void> | null = null;

/** Resolves when the editor can be used, rejects when every try has failed. Ask again to go on. */
export function loadMonaco(): Promise<void> {
  if (isThere()) return Promise.resolve();
  // One for all editors on the page: the tries of two would reset each other.
  if (!running) running = load().finally(() => { running = null; });
  return running;
}
