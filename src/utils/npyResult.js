// Decode model-runner results that arrive as download URLs.
//
// The model-runner returns a small result inline, as the ndarray dict hypha-rpc
// encodes: {_rtype: "ndarray", _rvalue, _rshape, _rdtype}. A result too large for
// one RPC message (about 256 KB encoded) is instead written to a temporary `.npy`
// file and returned as a presigned download URL string. Callers that expect the
// inline form read `_rshape` / `_rvalue` off a string and fail with an unrelated
// TypeError, so every result member goes through `resolveResultMember` first.

const NPY_MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY

// NumPy dtype kind+itemsize -> the `_rdtype` names imjoyToTfjs understands.
const NPY_DTYPES = {
  b1: "bool",
  u1: "uint8",
  i1: "int8",
  u2: "uint16",
  i2: "int16",
  u4: "uint32",
  i4: "int32",
  f4: "float32",
  f8: "float64",
  // 64-bit integers have no typed-array path in imjoyToTfjs; they are narrowed
  // below to int32 when every value fits, and to float64 otherwise.
  i8: "int64",
  u8: "uint64",
};

function parseHeader(bytes) {
  for (let i = 0; i < NPY_MAGIC.length; i++) {
    if (bytes[i] !== NPY_MAGIC[i]) {
      throw new Error("Model result is not a .npy file (bad magic bytes).");
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = bytes[6];
  // A download that stopped just after the magic bytes still gets this far, and reading the
  // header length off a DataView that short throws RangeError("Offset is outside the bounds of
  // the DataView"). That reached the user as the generic banner, when the cause is the same
  // truncation the check further down reports properly. Both are "truncated", so say so.
  const prelude = major >= 2 ? 12 : 10;
  if (bytes.byteLength < prelude) {
    throw new Error("Model result .npy is truncated.");
  }
  const headerLen = major >= 2 ? view.getUint32(8, true) : view.getUint16(8, true);
  const dataStart = prelude + headerLen;
  if (bytes.byteLength < dataStart) {
    // The header itself is incomplete, so the decode below would read past the end.
    throw new Error("Model result .npy is truncated.");
  }
  // The header is ASCII. Decoded by hand so no TextDecoder is needed.
  let header = "";
  for (let i = dataStart - headerLen; i < dataStart; i++) header += String.fromCharCode(bytes[i]);

  const descr = (header.match(/'descr'\s*:\s*'([^']*)'/) || [])[1];
  const fortran = /'fortran_order'\s*:\s*True/.test(header);
  const shapeMatch = header.match(/'shape'\s*:\s*\(([^)]*)\)/);
  if (!descr || !shapeMatch) {
    throw new Error("Model result .npy has an unreadable header.");
  }
  const shape = shapeMatch[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => parseInt(s, 10));
  return { descr, fortran, shape, dataStart };
}

// Reorder the elements of a Fortran-order (column-major) buffer into C order
// (row-major). Elements are moved whole, `itemSize` bytes at a time.
function fortranToC(src, shape, itemSize) {
  const ndim = shape.length;
  const out = new Uint8Array(src.length);
  if (ndim < 2) {
    out.set(src);
    return out;
  }
  // Element strides of the source in Fortran order: the first axis varies fastest.
  const fStride = new Array(ndim);
  fStride[0] = 1;
  for (let a = 1; a < ndim; a++) fStride[a] = fStride[a - 1] * shape[a - 1];
  const idx = new Array(ndim).fill(0);
  const count = src.length / itemSize;
  for (let c = 0; c < count; c++) {
    let f = 0;
    for (let a = 0; a < ndim; a++) f += idx[a] * fStride[a];
    out.set(src.subarray(f * itemSize, (f + 1) * itemSize), c * itemSize);
    // Advance the C-order index: the last axis varies fastest.
    for (let a = ndim - 1; a >= 0; a--) {
      if (++idx[a] < shape[a]) break;
      idx[a] = 0;
    }
  }
  return out;
}

/**
 * Decode `.npy` bytes into the inline ndarray dict the rest of the runner code
 * consumes. The returned `_rvalue` is little-endian, like an inline result.
 *
 * @param {ArrayBuffer|Uint8Array} input - the whole `.npy` file
 * @returns {{_rtype: string, _rvalue: Uint8Array, _rshape: number[], _rdtype: string}}
 */
export function npyToImJoy(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { descr, fortran, shape, dataStart } = parseHeader(bytes);
  const order = descr[0]; // '<' little, '>' big, '|' not applicable, '=' native
  const code = descr.slice(1);
  const dtype = NPY_DTYPES[code];
  if (!dtype) {
    throw new Error(`Model result .npy has an unsupported dtype (${descr}).`);
  }
  const itemSize = parseInt(code.slice(1), 10);
  const count = shape.reduce((a, b) => a * b, 1);
  const byteLength = count * itemSize;
  if (bytes.length - dataStart < byteLength) {
    throw new Error("Model result .npy is truncated.");
  }

  // Copy so the result owns an aligned buffer of exactly its data. np.save writes
  // an F-contiguous array (e.g. a transposed one) in Fortran order, so reorder it
  // to C order, which is what an inline result and imjoyToTfjs use.
  const raw = bytes.subarray(dataStart, dataStart + byteLength);
  const data = fortran ? fortranToC(raw, shape, itemSize) : raw.slice();
  if (order === ">" && itemSize > 1) {
    for (let i = 0; i < data.length; i += itemSize) {
      for (let j = i, k = i + itemSize - 1; j < k; j++, k--) {
        const t = data[j];
        data[j] = data[k];
        data[k] = t;
      }
    }
  }

  if (dtype === "int64" || dtype === "uint64") {
    // Read through DataView: the data is little-endian by now, and the values
    // become plain numbers (exact up to 2**53).
    const dv = new DataView(data.buffer);
    const wide = new Float64Array(count);
    let fits = true;
    for (let i = 0; i < count; i++) {
      const v = Number(dtype === "int64" ? dv.getBigInt64(i * 8, true) : dv.getBigUint64(i * 8, true));
      wide[i] = v;
      if (v < -2147483648 || v > 2147483647) fits = false;
    }
    const narrow = fits ? Int32Array.from(wide) : wide;
    return {
      _rtype: "ndarray",
      _rvalue: new Uint8Array(narrow.buffer),
      _rshape: shape,
      _rdtype: fits ? "int32" : "float64",
    };
  }

  return { _rtype: "ndarray", _rvalue: data, _rshape: shape, _rdtype: dtype };
}

/**
 * Return a result member in the inline ndarray form, downloading and decoding it
 * first when the runner returned a URL. Anything else passes through unchanged.
 *
 * @param {*} value - one member of a runner `result` dict
 * @param {typeof fetch} [fetchImpl] - injectable for tests
 */
export async function resolveResultMember(value, fetchImpl = fetch) {
  if (typeof value !== "string") return value;
  if (!/^https?:\/\//.test(value)) {
    // Echoing what arrived is the only clue to what the backend sent instead, but it is now
    // shown to a visitor rather than logged, and the value can be a traceback fragment. So it
    // is flattened to one line and stripped of control characters before being quoted, and the
    // full value still goes to the console.
    console.error("Model result was a string that is not a download URL:", value);
    const quoted = value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    throw new Error(`Model result is a string but not a download URL: ${quoted}`);
  }
  // A FAILED REQUEST IS NOT AN HTTP STATUS. A dropped connection, a reset mid-transfer, a DNS
  // failure and an error response without CORS headers all reject here rather than resolving
  // with `ok: false`, and the browser raises them as TypeError. Left unhandled they reached the
  // user as "Failed to run the model. See console for details.", which is the complaint this
  // whole path exists to answer, and it is the COMMONEST way a download fails.
  //
  // The wording deliberately does not quote the underlying error. Its text comes from the
  // browser, varies between them and can carry a URL or a traceback fragment, none of which
  // belongs in a panel a visitor reads. It goes to the console for whoever is debugging, and the
  // message keeps the "Could not download the model result" opening that marks it retryable.
  let resp;
  try {
    resp = await fetchImpl(value);
  } catch (err) {
    console.error("Model result download failed before any response:", err);
    throw new Error(
      "Could not download the model result: the connection to the server failed.",
    );
  }
  if (!resp.ok) {
    throw new Error(`Could not download the model result (HTTP ${resp.status}).`);
  }
  let buffer;
  try {
    buffer = await resp.arrayBuffer();
  } catch (err) {
    // The response began and then stopped. Distinct from the case above, because the server did
    // answer, so "the connection failed" would be misleading.
    console.error("Model result download stopped mid-transfer:", err);
    throw new Error(
      "Could not download the model result: the transfer stopped before it finished.",
    );
  }
  return npyToImJoy(new Uint8Array(buffer));
}
