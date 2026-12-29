import { estimatedSteps } from './trainingLength';


describe('estimatedSteps', () => {
  const run = { backend: 'cellpose', epochs: 20, trainImages: 2, validationImages: 1, batchSize: 1, samplesPerEpoch: 0 };

  it('counts a Cellpose epoch as every training image once', () => {
    expect(estimatedSteps(run)).toBe(40);
    expect(estimatedSteps({ ...run, batchSize: 2 })).toBe(20);
  });

  it('takes the held back fifth away only from 10 images without validation images', () => {
    expect(estimatedSteps({ ...run, trainImages: 9, validationImages: 0 })).toBe(180);
    expect(estimatedSteps({ ...run, trainImages: 10, validationImages: 0 })).toBe(160);
    expect(estimatedSteps({ ...run, trainImages: 10 })).toBe(200);
  });

  it('gives micro-SAM at least 100 crops an epoch, or the number of samples', () => {
    expect(estimatedSteps({ ...run, backend: 'microsam' })).toBe(2000);
    expect(estimatedSteps({ ...run, backend: 'microsam', samplesPerEpoch: 10 })).toBe(200);
  });
});
