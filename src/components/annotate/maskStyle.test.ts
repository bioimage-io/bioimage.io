import { LIGHT_MASK_OUTLINE, labelForKey, maskStyleSpec } from './maskStyle';

describe('how a mask is drawn', () => {
  it('draws nothing for a hidden label', () => {
    expect(maskStyleSpec({ color: '#e69f00', isActive: true, hidden: true, opacity: 0.5 })).toBeNull();
  });

  it('fills the active label at the slider opacity, and other labels at half of it', () => {
    const active = maskStyleSpec({ color: '#e69f00', isActive: true, hidden: false, opacity: 0.4 })!;
    const other = maskStyleSpec({ color: '#56b4e9', isActive: false, hidden: false, opacity: 0.4 })!;
    expect(active.fill).toBe('#e69f0066'); // 0.4 * 255 = 102 = 0x66
    expect(other.fill).toBe('#56b4e933'); // 0.2 * 255 = 51 = 0x33
    expect(active.stroke).toBe('#e69f00');
    expect(other.stroke).toBe('#56b4e999');
  });

  it('follows the slider to both ends', () => {
    expect(maskStyleSpec({ color: '#009e73', isActive: true, hidden: false, opacity: 0 })!.fill).toBe('#009e7300');
    expect(maskStyleSpec({ color: '#009e73', isActive: true, hidden: false, opacity: 1 })!.fill).toBe('#009e73ff');
    expect(maskStyleSpec({ color: '#009e73', isActive: true, hidden: false, opacity: 7 })!.fill).toBe('#009e73ff');
  });

  it('outlines a white mask so it reads on a bright image', () => {
    const white = maskStyleSpec({ color: '#ffffff', isActive: false, hidden: false, opacity: 0.4 })!;
    expect(white.stroke).toBe(LIGHT_MASK_OUTLINE);
    expect(white.strokeWidth).toBeGreaterThan(1);
  });
});

describe('number keys select labels', () => {
  const labels = ['er', 'mito', 'nucleus'];

  it('maps 1 to the first label and 3 to the third', () => {
    expect(labelForKey(labels, '1')).toBe('er');
    expect(labelForKey(labels, '3')).toBe('nucleus');
  });

  it('selects nothing past the last label, or for keys outside 1 to 8', () => {
    expect(labelForKey(labels, '4')).toBeNull();
    expect(labelForKey(labels, '0')).toBeNull();
    expect(labelForKey(labels, '9')).toBeNull();
    expect(labelForKey(labels, 'a')).toBeNull();
    expect(labelForKey(labels, '12')).toBeNull();
  });

  it('reaches the eighth label of a full dataset', () => {
    const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    expect(labelForKey(eight, '8')).toBe('h');
  });
});
