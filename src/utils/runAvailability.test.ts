import { AnsweredError, isServiceAway, isUnknownRun, ServiceAwayError } from './runAvailability';
import { RUNTIME_STARTING_MARKER } from './runnerErrors';

describe('whether anybody answered', () => {
  it.each([
    new ServiceAwayError(),
    new Error('Service not found: bioimage-io/worker-*:tester'),
    new Error('RemoteError: KeyError: Service not found: bioimage-io/worker-*:tester'),
    // The words of the server, as it sent them when a service left.
    new Error('RemoteError: Target peer ws/abc is not connected'),
    new Error('RemoteError:Target peer ws/abc is not connected\n'),
    new Error('Client disconnected: ws/abc'),
    new Error('RemoteError: Exception: Method expired or not found: services.tester.validate'),
    new Error('Peer ws/abc is not connected'),
    new Error("RemoteError: Traceback (most recent call last):\n  File \"a.py\", line 1, in b\n    raise c\nKeyError: 'Service not found: ws/gone-*:tester@*'\n"),
    new Error('Method call timed out: validate'),
    new Error('Connection is closed'),
    new Error('WebSocket connection error: close'),
    new Error('The client is not connected'),
    new TypeError('Failed to fetch'),
    `RuntimeError: ${RUNTIME_STARTING_MARKER}`,
  ])('nobody: %s', (error) => expect(isServiceAway(error)).toBe(true));

  it.each([
    new Error('FileNotFoundError: weights.pt not found'),
    new Error('ValueError: expected 3 axes'),
    new Error('Traceback (most recent call last): requests.ConnectionError: connection closed'),
    new Error('RuntimeError: model load failed'),
    new Error('ValueError: Graph disconnected: cannot obtain value for tensor x'),
    new Error('node conv1 is not connected to an output'),
    new Error('Connection refused while downloading weights from https://example.org'),
    new Error("RemoteError: KeyError: 'Unknown test_run_id'\nTraceback (most recent call last): connection closed"),
    new Error('RemoteError: requests.exceptions.ConnectionError: Connection is closed'),
    new AnsweredError('Connection is closed'),
    new Error('RemoteError: Traceback (most recent call last):\n  Service not found: was looked for\nValueError: Graph disconnected'),
    undefined,
  ])('somebody: %s', (error) => expect(isServiceAway(error)).toBe(false));
});

it('knows an unknown run only by the words of the service', () => {
  expect(isUnknownRun(new Error("RemoteError: KeyError: 'Unknown test_run_id: abc'"))).toBe(true);
  expect(isUnknownRun(new Error('RemoteError: KeyError: Unknown request_id abc'))).toBe(true);
  expect(isUnknownRun(new Error('RemoteError: Target peer ws/abc is not connected'))).toBe(false);
  expect(isUnknownRun(new Error('something nobody thought of'))).toBe(false);
});
