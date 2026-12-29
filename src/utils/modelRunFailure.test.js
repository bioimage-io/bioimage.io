import { ModelRunnerEngine } from './modelRun';
import { AnsweredError, isServiceAway } from './runAvailability';

const engineWith = (getStatus) => {
  const engine = new ModelRunnerEngine('https://example.org');
  engine.bioengineExecutor.runner = { get_infer_status: getStatus };
  return engine;
};
const failureOf = (engine) => engine.resumeInfer('a-run').then(() => null, (error) => error);

it.each([
  'ValueError: Graph disconnected: cannot obtain value for tensor x',
  'Connection is closed',
])('a failure of the model is never an outage: %s', async (error) => {
  const failure = await failureOf(engineWith(async () => ({ result: { error } })));
  expect(failure.message).toBe(error);
  expect(isServiceAway(failure)).toBe(false);
});

it('CONTROL a service that is gone during the run is one', async () => {
  const failure = await failureOf(engineWith(async () => { throw new Error('Method call timed out: get_infer_status'); }));
  expect(isServiceAway(failure)).toBe(true);
});

it('forgets the tile before when the next one is not taken', async () => {
  const engine = engineWith(async () => ({ result: {} }));
  const { bioengineExecutor } = engine;
  bioengineExecutor.runner.infer = async () => 'the-first';
  await bioengineExecutor.execute('a-model');
  expect(engine.currentRequestId).toBe('the-first');
  bioengineExecutor.runner.infer = async () => { throw new Error('Method call timed out: infer'); };
  await expect(bioengineExecutor.execute('a-model')).rejects.toThrow('timed out');
  expect(engine.currentRequestId).toBeNull();
});

it('knows no run of before once a new one begins', () => {
  const engine = engineWith(async () => ({}));
  engine.bioengineExecutor.currentRequestId = 'an-old-one';
  engine.forgetRequest();
  expect(engine.currentRequestId).toBeNull();
});

it.each([[5], ['https://example.org/result.npy']])('a result that is no set of outputs is an answer about the run: %s', async (result) => {
  const failure = await failureOf(engineWith(async () => ({ result })));
  expect(failure).toBeInstanceOf(AnsweredError);
  expect(failure.message).toContain(`a single ${typeof result}`);
});
