import { GIVE_UP_AFTER_MS, loadMonaco, MONACO_URL, RETRY_AFTER_MS } from './loadMonaco';

/** The editor's module loader, whose first tries fail as often as asked. */
const fakeLoader = (failures: number) => {
  let left = failures;
  const load = jest.fn((_modules: string[], done: () => void, fail: (error: Error) => void) => {
    if (left > 0) { left -= 1; fail(new Error('lost')); return; }
    (window as any).monaco = { editor: {} };
    done();
  });
  const reset = jest.fn();
  (window as any).require = Object.assign(load, { reset, config: jest.fn() });
  return { load, reset };
};

let noPatience = false;

beforeEach(() => {
  noPatience = false;
  delete (window as any).monaco;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  // Every wait between two tries is over at once. The limit for one try never comes, unless asked.
  jest.spyOn(global, 'setTimeout').mockImplementation(((done: () => void, ms: number) => {
    if (ms !== GIVE_UP_AFTER_MS || noPatience) done();
    return 0;
  }) as any);
});
afterEach(() => { jest.restoreAllMocks(); delete (window as any).require; delete (window as any).monaco; });

it('asks again after a loss, and makes the loader forget the file that failed', async () => {
  const { load, reset } = fakeLoader(2);
  await loadMonaco();
  expect(load).toHaveBeenCalledTimes(3);
  expect(reset).toHaveBeenCalledTimes(3);
});

it('gives up after the last try, and starts anew when asked again', async () => {
  const tries = RETRY_AFTER_MS.length + 1;
  const { load } = fakeLoader(tries);
  await expect(loadMonaco()).rejects.toThrow('lost');
  expect(load).toHaveBeenCalledTimes(tries);
  await loadMonaco();
  expect(load).toHaveBeenCalledTimes(tries + 1);
});

it('loads once for several editors, and not at all when the editor is there', async () => {
  const { load } = fakeLoader(0);
  await Promise.all([loadMonaco(), loadMonaco()]);
  await loadMonaco();
  expect(load).toHaveBeenCalledTimes(1);
});

it('notices a lost style sheet, which the loader only logs, and takes its element away', async () => {
  let tries = 0;
  (window as any).require = Object.assign((_modules: string[], done: () => void) => {
    tries += 1;
    if (tries === 2) { (window as any).monaco = { editor: {} }; done(); return; }
    const sheet = document.createElement('link');
    sheet.href = `${MONACO_URL}/editor/editor.main.css`;
    document.head.appendChild(sheet);
    sheet.dispatchEvent(new Event('error'));
  }, { reset: jest.fn(), config: jest.fn() });
  await loadMonaco();
  expect(tries).toBe(2);
  expect(document.querySelector('link[href*="editor.main.css"]')).toBeNull();
});

it('gives up at once on a request that is never answered, so that the person can decide', async () => {
  noPatience = true;
  const never = jest.fn();
  (window as any).require = Object.assign(never, { reset: jest.fn(), config: jest.fn() });
  await expect(loadMonaco()).rejects.toThrow('did not arrive in time');
  expect(never).toHaveBeenCalledTimes(1);
});

it('asks for other addresses after a request that was never answered', async () => {
  const config = jest.fn();
  noPatience = true;
  (window as any).require = Object.assign(jest.fn(), { reset: jest.fn(), config });
  await expect(loadMonaco()).rejects.toThrow('did not arrive in time');
  const before = config.mock.calls[0][0].urlArgs;

  noPatience = false;
  (window as any).require = Object.assign((_modules: string[], done: () => void) => {
    (window as any).monaco = { editor: {} };
    done();
  }, { reset: jest.fn(), config });
  await loadMonaco();
  expect(config.mock.calls[1][0].urlArgs).toMatch(/^again=\d+$/);
  expect(config.mock.calls[1][0].urlArgs).not.toBe(before);
  // Taken away again before anybody uses the editor.
  expect(config.mock.calls[2][0]).toEqual({ urlArgs: '' });
});
