import {
  planParts,
  partPlanProblems,
  MIN_PART_BYTES,
  MAX_PART_BYTES,
  MAX_PARTS,
  DEFAULT_PART_BYTES,
} from './multipartPlan';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

describe('when multipart is worth it at all', () => {
  it('returns null when one part would do, so a small file takes the single PUT path', () => {
    expect(planParts(0)).toBeNull();
    expect(planParts(1)).toBeNull();
    expect(planParts(DEFAULT_PART_BYTES)).toBeNull();
  });

  it('plans from one byte over the part size up', () => {
    expect(planParts(DEFAULT_PART_BYTES + 1)).not.toBeNull();
    expect(planParts(DEFAULT_PART_BYTES + 1)!.parts.length).toBe(2);
  });

  // THE HAZARD IN THE SINGLE-PUT ANSWER. Null tells the caller to send the whole file in one
  // request, and S3 will not take a single object over 5 GiB. So null must never come back for a
  // file above that, however large a part the caller asked for.
  it('never answers "single PUT" for a file above the single-object limit', () => {
    const sixGiB = 6 * GiB;
    expect(planParts(sixGiB, 6 * GiB)).not.toBeNull();
    expect(planParts(sixGiB, MAX_PART_BYTES * 2)).not.toBeNull();
    const plan = planParts(sixGiB, 6 * GiB)!;
    expect(plan.partSize).toBeLessThanOrEqual(MAX_PART_BYTES);
    expect(partPlanProblems(plan)).toEqual([]);
  });

  it('rejects a size that is not a size', () => {
    expect(() => planParts(-1)).toThrow(/cannot plan/i);
    expect(() => planParts(NaN)).toThrow(/cannot plan/i);
  });
});

describe('the parts cover the file exactly', () => {
  // Sizes around the boundaries: one byte over a part, one byte under a multiple, exactly a
  // multiple, and a real model weight size. Each is driven with a 5 MiB part so it genuinely
  // splits; the sizes that fit in one part are the single-PUT case asserted above.
  const sizes = [
    MIN_PART_BYTES + 1,
    MIN_PART_BYTES * 2,
    DEFAULT_PART_BYTES - 1,
    DEFAULT_PART_BYTES,
    DEFAULT_PART_BYTES + 1,
    115785997, // affable-shark's weights.pt
    1 * GiB,
    1 * GiB + 1,
  ];

  it.each(sizes)('%i bytes: contiguous, 1-based, summing to the whole file', (size) => {
    const plan = planParts(size, MIN_PART_BYTES)!;
    expect(plan).not.toBeNull();
    // The independent oracle, not the planner's own arithmetic repeated.
    expect(partPlanProblems(plan)).toEqual([]);
    expect(plan.parts.reduce((s, p) => s + p.size, 0)).toBe(size);
    expect(plan.parts[0].start).toBe(0);
    expect(plan.parts[plan.parts.length - 1].end).toBe(size);
  });

  it('numbers parts from 1, because 0 is rejected on completion', () => {
    const plan = planParts(50 * MiB)!;
    expect(plan.parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4]);
  });

  // THE LAST PART IS THE EXEMPT ONE. A 1 GiB file with 16 MiB parts leaves a remainder, and
  // padding it or dropping it are both wrong.
  it('lets the final part be smaller than the minimum, and no other', () => {
    const plan = planParts(MIN_PART_BYTES * 2 + 17, MIN_PART_BYTES)!;
    const last = plan.parts[plan.parts.length - 1];
    expect(last.size).toBe(17);
    expect(last.size).toBeLessThan(MIN_PART_BYTES);
    for (const part of plan.parts.slice(0, -1)) {
      expect(part.size).toBeGreaterThanOrEqual(MIN_PART_BYTES);
    }
    expect(partPlanProblems(plan)).toEqual([]);
  });
});

describe('the part-count cap, which is the limit that actually bites', () => {
  // A fixed part size is fine until it is not. At 16 MiB a file over ~156 GB needs more than
  // 10,000 parts, and the server refuses before signing anything. The part size has to grow.
  it('grows the part size rather than exceeding the cap', () => {
    const huge = 400 * GiB;
    const plan = planParts(huge, DEFAULT_PART_BYTES)!;
    expect(plan.parts.length).toBeLessThanOrEqual(MAX_PARTS);
    expect(plan.partSize).toBeGreaterThan(DEFAULT_PART_BYTES);
    expect(partPlanProblems(plan)).toEqual([]);
  });

  // CONTROL. If the planner had honoured the requested size, this is the number the server would
  // have refused, so the assertion above is testing something real.
  it('CONTROL the requested part size would have exceeded the cap here', () => {
    const huge = 400 * GiB;
    expect(Math.ceil(huge / DEFAULT_PART_BYTES)).toBeGreaterThan(MAX_PARTS);
  });

  it('a file just under the cap at the default size keeps the default', () => {
    const size = DEFAULT_PART_BYTES * (MAX_PARTS - 1);
    const plan = planParts(size, DEFAULT_PART_BYTES)!;
    expect(plan.partSize).toBe(DEFAULT_PART_BYTES);
    expect(plan.parts.length).toBe(MAX_PARTS - 1);
  });

  it('never plans a part above the maximum, and says so when that is impossible', () => {
    // Above 10,000 * 5 GiB there is no legal plan.
    const impossible = MAX_PARTS * MAX_PART_BYTES + 1;
    expect(() => planParts(impossible)).toThrow(/cannot be uploaded/i);
  });

  it('the largest legal file is still planned', () => {
    const plan = planParts(MAX_PARTS * MAX_PART_BYTES)!;
    expect(plan.parts.length).toBe(MAX_PARTS);
    expect(plan.partSize).toBe(MAX_PART_BYTES);
    expect(partPlanProblems(plan)).toEqual([]);
  });
});

describe('a requested part size below the minimum is raised to it', () => {
  it('ignores a 1 KiB request, which S3 would reject on completion', () => {
    const plan = planParts(100 * MiB, 1024)!;
    expect(plan.partSize).toBe(MIN_PART_BYTES);
    expect(partPlanProblems(plan)).toEqual([]);
  });
});

describe('partPlanProblems is a real check, not a rubber stamp', () => {
  // If this validator accepted anything, every `toEqual([])` above would be meaningless.
  const good = () => planParts(50 * MiB)!;

  it('catches a gap between parts', () => {
    const plan = good();
    plan.parts[1].start += 1;
    expect(partPlanProblems(plan).join(' ')).toMatch(/does not start where/i);
  });

  it('catches a non-final part below the minimum', () => {
    const plan = good();
    plan.parts[0].size = 1024;
    expect(partPlanProblems(plan).join(' ')).toMatch(/below the .* minimum/i);
  });

  it('catches parts that do not cover the file', () => {
    const plan = good();
    plan.parts.pop();
    expect(partPlanProblems(plan).join(' ')).toMatch(/cover \d+ bytes of \d+/i);
  });

  it('catches 0-based numbering', () => {
    const plan = good();
    plan.parts.forEach((p) => { p.partNumber -= 1; });
    expect(partPlanProblems(plan).join(' ')).toMatch(/is numbered/i);
  });
});
