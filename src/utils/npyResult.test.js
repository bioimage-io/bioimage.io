import { npyToImJoy, resolveResultMember } from './npyResult';
import { imjoyToTfjs } from './imgProcess';
import { ModelRunnerEngine } from './modelRun';
import * as tf from '@tensorflow/tfjs-core';

// Every fixture below was written by `np.save` (NumPy), base64-encoded, so the
// decoder is checked against the real file format rather than a hand-built one.
const NPY = {
  // np.arange(6, dtype='<f4').reshape(1, 2, 3) / 2
  f32: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPGY0JywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDEsIDIsIDMpLCB9ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAAAAAAAAAPwAAgD8AAMA/AAAAQAAAIEA=',
  // np.array([[1, -2], [300, -400]], dtype='>i2')
  be_i2: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPmkyJywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDIsIDIpLCB9ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAAf/+ASz+cA==',
  // np.array([0, 5, 7], dtype='<i8')
  i8_small: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPGk4JywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDMsKSwgfSAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAAAAAAAAAAAUAAAAAAAAABwAAAAAAAAA=',
  // np.array([1, 2**40], dtype='<i8')
  i8_big: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPGk4JywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDIsKSwgfSAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoBAAAAAAAAAAAAAAAAAQAA',
  // np.array([True, False, True])
  bool: 'k05VTVBZAQB2AHsnZGVzY3InOiAnfGIxJywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDMsKSwgfSAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoBAAE=',
  // np.asfortranarray(np.arange(6, dtype='<f4').reshape(2, 3))
  fortran: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPGY0JywgJ2ZvcnRyYW5fb3JkZXInOiBUcnVlLCAnc2hhcGUnOiAoMiwgMyksIH0gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAAAAAAABAQAAAgD8AAIBAAAAAQAAAoEA=',
  // np.array([[0, 7], [255, 3]], dtype='|u1'), a label-like mask
  u1: 'k05VTVBZAQB2AHsnZGVzY3InOiAnfHUxJywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDIsIDIpLCB9ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAB/8D',
  // np.array([[1, -5], [70000, 0]], dtype='<i4'), int32 labels
  i4: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPGk0JywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDIsIDIpLCB9ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoBAAAA+////3ARAQAAAAAA',
  // np.array([1.5, -2.0, 0.25], dtype='>f4')
  be_f4: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPmY0JywgJ2ZvcnRyYW5fb3JkZXInOiBGYWxzZSwgJ3NoYXBlJzogKDMsKSwgfSAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAo/wAAAwAAAAD6AAAA=',
  // np.arange(24, dtype='<f4').reshape(2, 3, 4).transpose(): shape (4, 3, 2), F-contiguous,
  // the case a model output that went through a full axis reversal produces
  fortran3d: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPGY0JywgJ2ZvcnRyYW5fb3JkZXInOiBUcnVlLCAnc2hhcGUnOiAoNCwgMywgMiksIH0gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAAAAAAACAPwAAAEAAAEBAAACAQAAAoEAAAMBAAADgQAAAAEEAABBBAAAgQQAAMEEAAEBBAABQQQAAYEEAAHBBAACAQQAAiEEAAJBBAACYQQAAoEEAAKhBAACwQQAAuEE=',
  // np.asfortranarray(np.array([[1, -2, 3], [400, -500, 6]], dtype='>i2')): Fortran AND big-endian
  fortran_be_i2: 'k05VTVBZAQB2AHsnZGVzY3InOiAnPmkyJywgJ2ZvcnRyYW5fb3JkZXInOiBUcnVlLCAnc2hhcGUnOiAoMiwgMyksIH0gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAoAAQGQ//7+DAADAAY=',
};

// What NumPy itself reports for each fixture: shape, dtype after decoding, and
// a.flatten(order='C').tolist(). Every fixture is checked against this, both decoded
// directly and delivered as a URL result.
const EXPECTED = {
  f32: { shape: [1, 2, 3], dtype: 'float32', values: [0, 0.5, 1, 1.5, 2, 2.5] },
  be_i2: { shape: [2, 2], dtype: 'int16', values: [1, -2, 300, -400] },
  i8_small: { shape: [3], dtype: 'int32', values: [0, 5, 7] },
  i8_big: { shape: [2], dtype: 'float64', values: [1, 2 ** 40] },
  bool: { shape: [3], dtype: 'bool', values: [255, 0, 255] },
  fortran: { shape: [2, 3], dtype: 'float32', values: [0, 1, 2, 3, 4, 5] },
  u1: { shape: [2, 2], dtype: 'uint8', values: [0, 7, 255, 3] },
  i4: { shape: [2, 2], dtype: 'int32', values: [1, -5, 70000, 0] },
  be_f4: { shape: [3], dtype: 'float32', values: [1.5, -2, 0.25] },
  fortran3d: {
    shape: [4, 3, 2],
    dtype: 'float32',
    values: [0, 12, 4, 16, 8, 20, 1, 13, 5, 17, 9, 21, 2, 14, 6, 18, 10, 22, 3, 15, 7, 19, 11, 23],
  },
  fortran_be_i2: { shape: [2, 3], dtype: 'int16', values: [1, -2, 3, 400, -500, 6] },
};
const bytes = (key) => Uint8Array.from(Buffer.from(NPY[key], 'base64'));
const values = (arr) => Array.from(imjoyToTfjs(arr).dataSync());

describe('npyToImJoy', () => {
  test('float32 decodes to the inline ndarray form imjoyToTfjs reads', () => {
    const arr = npyToImJoy(bytes('f32'));
    expect(arr._rtype).toBe('ndarray');
    expect(arr._rshape).toEqual([1, 2, 3]);
    expect(arr._rdtype).toBe('float32');
    expect(values(arr)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
  });

  test('big-endian int16 is byte-swapped to little-endian', () => {
    const arr = npyToImJoy(bytes('be_i2'));
    expect(arr._rdtype).toBe('int16');
    expect(values(arr)).toEqual([1, -2, 300, -400]);
  });

  test('int64 that fits is narrowed to int32', () => {
    const arr = npyToImJoy(bytes('i8_small'));
    expect(arr._rdtype).toBe('int32');
    expect(values(arr)).toEqual([0, 5, 7]);
  });

  test('int64 that does not fit int32 becomes float64, value kept', () => {
    const arr = npyToImJoy(bytes('i8_big'));
    expect(arr._rdtype).toBe('float64');
    expect(values(arr)).toEqual([1, 2 ** 40]);
  });

  test('bool decodes as bool', () => {
    const arr = npyToImJoy(bytes('bool'));
    expect(arr._rdtype).toBe('bool');
    expect(Array.from(arr._rvalue)).toEqual([1, 0, 1]);
  });

  test.each(Object.keys(EXPECTED))('%s decodes to what NumPy reports', (key) => {
    const arr = npyToImJoy(bytes(key));
    expect(arr._rshape).toEqual(EXPECTED[key].shape);
    expect(arr._rdtype).toBe(EXPECTED[key].dtype);
    expect(values(arr)).toEqual(EXPECTED[key].values);
  });

  test('a non-npy payload is refused', () => {
    expect(() => npyToImJoy(Uint8Array.from(Buffer.from('<html>expired</html>')))).toThrow(/not a \.npy/);
  });
});

describe('resolveResultMember', () => {
  const okFetch = (key) =>
    jest.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes(key).buffer }));

  test('an inline ndarray passes through untouched, and nothing is fetched', async () => {
    const inline = { _rtype: 'ndarray', _rvalue: new Uint8Array(4), _rshape: [1], _rdtype: 'float32' };
    const fetchImpl = jest.fn();
    await expect(resolveResultMember(inline, fetchImpl)).resolves.toBe(inline);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('a URL string is downloaded and decoded', async () => {
    const fetchImpl = okFetch('f32');
    const arr = await resolveResultMember('https://example.org/temp/x.npy?X-Amz-Expires=3600', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith('https://example.org/temp/x.npy?X-Amz-Expires=3600');
    expect(arr._rshape).toEqual([1, 2, 3]);
  });

  test.each(Object.keys(EXPECTED))('%s delivered as a URL result decodes to what NumPy reports', async (key) => {
    const arr = await resolveResultMember('https://example.org/temp/out.npy?sig=1', okFetch(key));
    expect(arr._rshape).toEqual(EXPECTED[key].shape);
    expect(arr._rdtype).toBe(EXPECTED[key].dtype);
    expect(values(arr)).toEqual(EXPECTED[key].values);
  });

  test('a failed download says so instead of failing later on the shape', async () => {
    const fetchImpl = jest.fn(async () => ({ ok: false, status: 403 }));
    await expect(resolveResultMember('https://example.org/x.npy', fetchImpl)).rejects.toThrow(/HTTP 403/);
  });

  test('a string that is not a URL is refused', async () => {
    await expect(resolveResultMember('oops', jest.fn())).rejects.toThrow(/not a download URL/);
  });
});

describe('ModelRunnerEngine.submitTensor with a URL result', () => {
  const RDF = {
    inputs: [{ id: 'input0', data: { type: 'float32' }, axes: [] }],
    outputs: [{ id: 'output0', axes: [] }],
  };
  let realFetch;
  beforeEach(() => {
    realFetch = global.fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  const engineReturning = (resp) => {
    const engine = new ModelRunnerEngine();
    engine.rdf = RDF;
    engine.modelId = 'some-model';
    engine.inputEndianness = '<';
    engine.bioengineExecutor = { execute: jest.fn(async () => resp) };
    return engine;
  };

  test('returns the decoded array, the same form an inline result has', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes('f32').buffer }));
    const engine = engineReturning({ output0: 'https://example.org/temp/out.npy?sig=1' });
    const out = await engine.submitTensor(tf.zeros([1, 1, 2, 3]));
    expect(out._rshape).toEqual([1, 2, 3]);
    expect(values(out)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
  });

  test('an inline result is returned as before', async () => {
    global.fetch = jest.fn();
    const inline = npyToImJoy(bytes('f32'));
    const engine = engineReturning({ output0: inline });
    await expect(engine.submitTensor(tf.zeros([1, 1, 2, 3]))).resolves.toBe(inline);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  // The WORDING of this failure changed, the behaviour did not. It used to read
  // `Model returned no output named "output0" (got: something_else).`, which was written for a
  // console. The same message is now shown to the visitor in the info panel, so it is phrased
  // for one, and the assertion checks the two things that carry meaning: that the output this
  // model declares is named, and that whatever came back instead is named too. Both are what
  // make the message actionable, and neither depends on the sentence around them.
  test('a result without the declared output names what it did get', async () => {
    const engine = engineReturning({ something_else: 'x' });
    await expect(engine.submitTensor(tf.zeros([1, 1, 2, 3]))).rejects.toThrow(/"output0"/);
    await expect(engine.submitTensor(tf.zeros([1, 1, 2, 3]))).rejects.toThrow(/"something_else"/);
  });
});
