import { checkTrainingService, describeServiceGpu } from './trainingServiceCheck';

const caps = { gpus: { cellpose: { available: true, device_name: 'Tesla T4', total_mb: 14911 } }, models: [] };
const serverWith = (getService: jest.Mock) => ({ getService });

describe('checking a fine-tuning service id', () => {
  it('accepts a fine-tuning service and names its GPU', async () => {
    const getService = jest.fn().mockResolvedValue({ get_training_capabilities: jest.fn().mockResolvedValue(caps) });
    await expect(checkTrainingService(serverWith(getService), 'my-ws/model-finetune')).resolves.toEqual({
      ok: true,
      gpu: 'Tesla T4, 15 GB',
    });
    // Unqualified: resolved with a mode, as a training call would be.
    expect(getService).toHaveBeenCalledWith('my-ws/model-finetune', { mode: 'random' });
  });

  it('resolves a fully qualified id as given', async () => {
    const getService = jest.fn().mockResolvedValue({ get_training_capabilities: jest.fn().mockResolvedValue(caps) });
    await checkTrainingService(serverWith(getService), 'ws/client-1:model-finetune');
    expect(getService).toHaveBeenCalledWith('ws/client-1:model-finetune');
  });

  it('says when nothing runs under the id (the Hypha text, measured)', async () => {
    const getService = jest.fn().mockRejectedValue(new Error("KeyError: 'Service not found: bioimage-io/*:typo@*'"));
    await expect(checkTrainingService(serverWith(getService), 'bioimage-io/typo')).resolves.toMatchObject({
      ok: false,
      cause: 'not_found',
      message: 'No service with this id is running.',
    });
  });

  it('refuses a running service that is not a fine-tuner', async () => {
    const getService = jest.fn().mockResolvedValue({ get_dataset: jest.fn() });
    await expect(checkTrainingService(serverWith(getService), 'bioimage-io/annotation-broker')).resolves.toMatchObject({
      ok: false,
      cause: 'not_finetune',
    });
  });

  it('says when access is refused', async () => {
    const getService = jest.fn().mockRejectedValue(new Error('PermissionError: Permission denied for workspace ws-x'));
    await expect(checkTrainingService(serverWith(getService), 'ws-x/model-finetune')).resolves.toMatchObject({
      ok: false,
      cause: 'denied',
    });
  });

  it('gives up on a service that never answers', async () => {
    const getService = jest.fn().mockResolvedValue({ get_training_capabilities: () => new Promise(() => {}) });
    await expect(checkTrainingService(serverWith(getService), 'ws/slow', 20)).resolves.toMatchObject({
      ok: false,
      cause: 'timeout',
    });
  });

  it('does not try without a connection', async () => {
    await expect(checkTrainingService(null, 'ws/model-finetune')).resolves.toMatchObject({ ok: false, cause: 'offline' });
  });

  it('reports no GPU when none is available', () => {
    expect(describeServiceGpu({ gpus: { cellpose: { available: false } }, models: [] })).toBeNull();
  });
});
