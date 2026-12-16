import { exampleKey, exampleStems, isExample } from './labelExamples';

describe('label examples', () => {
  const ex = [{ stem: 'img1', timestamp: '20261208-101010', user_folder: 'user-a' }];

  it('matches a listed pair to its pointer by annotator, image and save time', () => {
    expect(isExample({ userFolder: 'user-a', stem: 'img1', timestamp: '20261208-101010' }, ex)).toBe(true);
  });

  it('does not match another save of the same image (control)', () => {
    expect(isExample({ userFolder: 'user-a', stem: 'img1', timestamp: '20261208-101011' }, ex)).toBe(false);
    expect(isExample({ userFolder: 'user-b', stem: 'img1', timestamp: '20261208-101010' }, ex)).toBe(false);
  });

  it('treats no examples as none', () => {
    expect(isExample({ userFolder: 'user-a', stem: 'img1', timestamp: '20261208-101010' }, undefined)).toBe(false);
    expect(exampleStems(undefined).size).toBe(0);
  });

  it('keys a pointer and a listed pair the same way', () => {
    expect(exampleKey(ex[0])).toBe(exampleKey({ userFolder: 'user-a', stem: 'img1', timestamp: '20261208-101010' }));
  });
});
