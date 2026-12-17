/**
 * Tests for the run list and the loss curve.
 *
 * The fixtures are REAL documents, trimmed, taken from the live service on
 * 2026-11-25 rather than invented. That is deliberate: the design note this
 * page was specified against names five fields that no session carries, so a
 * suite built on a shape this file made up could be entirely green against a
 * page that renders nothing. Where a number appears below (50 epochs, 44
 * nulls, 81 of 81) it was counted, not estimated.
 */

import {
  annotationLabelOf,
  countByOutcome,
  elapsedSecondsOf,
  formatElapsed,
  hasLossCurve,
  isTerminalOutcome,
  lossSeriesOf,
  outcomeOfStatus,
  phaseLabelOf,
  runsForDataset,
  runsFromSessions,
  TrainingSessionDoc,
  waitingSecondsOf,
} from './trainingRuns';
import { outcomeForStatus } from './trainingProgress';

/** A real completed Cellpose run: 50 epochs, dense train, 6 of 50 validations. */
const CELLPOSE_50: TrainingSessionDoc = {
  session_id: '2026-11-13-165101-b043de26',
  status: 'COMPLETED',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'cells',
  n_epochs: 50,
  n_epochs_completed: 50,
  n_epochs_completed_basis: 'floor_if_completed',
  created_at: 1794600000,
  start_time: 1794600002,
  end_time: 1794601002,
  elapsed_s: 1000,
  checkpoint_available: true,
  n_train_inputs: 4,
  // Index is the epoch. The first eight real values, then filled so the
  // length is the 50 the run asked for, which is the property that makes
  // index-equals-epoch safe.
  train_losses: [
    4.820618961751461, 6.589447927474976, 5.067787487059832, 4.17963740453124,
    4.4505983769893644, 3.9874454021453856, 2.789532369375229, 2.1052320413291454,
    ...Array.from({ length: 42 }, (_, i) => 2 - i * 0.01),
  ],
  // Validation ran at epochs 0, 5, 10, 20, 30, 40. Everything else is null,
  // which is cellpose's own off-cadence marker once the backend has mapped its
  // literal 0.0 to null.
  test_losses: Array.from({ length: 50 }, (_, i) =>
    [0, 5, 10, 20, 30, 40].includes(i) ? 5.53 - i * 0.05 : null,
  ),
};

/** A real completed micro-SAM run: measured epochs, and NO loss arrays at all. */
const MICROSAM_2: TrainingSessionDoc = {
  session_id: '2026-11-14-180236-aa6fa191',
  status: 'COMPLETED',
  backend: 'microsam',
  model_type: 'vit_b_lm',
  label: 'fig4-probe-training-path-vit_b_lm-e2-i5',
  n_epochs: 2,
  n_epochs_completed: 2,
  n_epochs_completed_basis: 'measured',
  created_at: 1794675756.4,
  start_time: 1794675759.7,
  end_time: 1794676217.5,
  elapsed_s: 457.8,
  checkpoint_available: true,
  n_train_inputs: 5,
};

/** A real failure that never started: no start_time, no n_epochs, no curve. */
const FAILED_INGEST: TrainingSessionDoc = {
  session_id: '2026-11-25-042927-fee2cd2e',
  status: 'FAILED',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'tutorial-cpsam',
  created_at: 1795577367.6,
  checkpoint_available: false,
  message: 'No training pairs with foreground labels after ingestion.',
};

describe('outcomeOfStatus', () => {
  it('maps the three terminal statuses the service actually reports', () => {
    // Measured over 261 sessions: COMPLETED 139, FAILED 116, STOPPED 6.
    expect(outcomeOfStatus('COMPLETED')).toBe('completed');
    expect(outcomeOfStatus('FAILED')).toBe('failed');
    expect(outcomeOfStatus('STOPPED')).toBe('stopped');
  });

  it('treats the in-flight statuses as running', () => {
    expect(outcomeOfStatus('PREPARING')).toBe('running');
    expect(outcomeOfStatus('TRAINING')).toBe('running');
  });

  it('calls an unheard-of status unknown rather than failed', () => {
    // Inventing an outcome is the failure mode here: a page that paints an
    // unrecognised status as failed tells the user their run died when
    // nothing said so. This page meets older and newer workers both.
    expect(outcomeOfStatus('SOMETHING_NEW')).toBe('unknown');
    expect(outcomeOfStatus(null)).toBe('unknown');
    expect(outcomeOfStatus(undefined)).toBe('unknown');
    expect(isTerminalOutcome('unknown')).toBe(false);
    expect(isTerminalOutcome('running')).toBe(false);
  });

  it('matches the wire EXACTLY, so it cannot disagree with the epoch bar', () => {
    // A lowercase 'completed' is unknown here because the bar's own test is
    // `status === 'COMPLETED'`. Reading it loosely here was caught by the
    // cross-check below: it produced a success badge above a bar painted the
    // colour of failure. All 261 measured sessions send uppercase.
    expect(outcomeOfStatus('completed')).toBe('unknown');
    expect(outcomeOfStatus('Completed')).toBe('unknown');
  });
});

describe('the two status tables agree with each other', () => {
  it('is completed here if and only if it is completed for the epoch bar', () => {
    // There are two readings of one wire field: this module's five-way outcome
    // for the badge, and trainingProgress.outcomeForStatus's two-way answer
    // for whether the epoch bar may be painted the colour of success. Two
    // tables over one field drift, and the way that drift shows up is a run
    // wearing a FAILED badge above a green bar. This pins them.
    const statuses = [
      'COMPLETED',
      'completed',
      'FAILED',
      'STOPPED',
      'TRAINING',
      'PREPARING',
      'SOMETHING_NEW',
      '',
      null,
      undefined,
    ];
    for (const status of statuses) {
      const mine = outcomeOfStatus(status as string) === 'completed';
      const bar = outcomeForStatus(status as string) === 'completed';
      expect([status, mine]).toEqual([status, bar]);
    }
  });

  it('and the bar never calls a non-terminal run successful', () => {
    expect(outcomeForStatus('TRAINING')).toBe('unsuccessful');
    expect(outcomeOfStatus('TRAINING')).toBe('running');
  });
});

describe('lossSeriesOf', () => {
  it('reads the dense train curve with index as the epoch', () => {
    const series = lossSeriesOf(CELLPOSE_50);
    expect(series.train).toHaveLength(50);
    expect(series.train[0]).toEqual({ epoch: 0, value: 4.820618961751461 });
    expect(series.train[5].epoch).toBe(5);
    expect(series.train[5].value).toBeCloseTo(3.9874454021453856);
    // The property the whole positional read rests on, and the one that was
    // measured true on 81 of 81 sessions carrying a curve.
    expect(series.lengthMatchesRequest).toBe(true);
    expect(series.nEpochs).toBe(50);
  });

  it('keeps only the epochs where validation RAN, as gaps rather than zeros', () => {
    const series = lossSeriesOf(CELLPOSE_50);
    // 6 of 50. The other 44 are null on the wire.
    expect(series.val.map((p) => p.epoch)).toEqual([0, 5, 10, 20, 30, 40]);
    expect(series.val).toHaveLength(6);
    // The failure this guards: 44 nulls rendered as numbers would draw a loss
    // collapsing to zero on 44 epochs out of 50.
    expect(series.val.some((p) => p.value === 0)).toBe(false);
  });

  it('returns empty series for a run that reports no curve, without throwing', () => {
    // micro-SAM runs carry measured epoch progress and no loss arrays at all,
    // so "no curve" is a normal state and not a broken session.
    const series = lossSeriesOf(MICROSAM_2);
    expect(series.train).toEqual([]);
    expect(series.val).toEqual([]);
    expect(hasLossCurve(series)).toBe(false);
    expect(hasLossCurve(lossSeriesOf(CELLPOSE_50))).toBe(true);
  });

  it('survives null, undefined and a document with nothing in it', () => {
    for (const input of [null, undefined, {} as TrainingSessionDoc]) {
      const series = lossSeriesOf(input);
      expect(series.train).toEqual([]);
      expect(series.lengthMatchesRequest).toBe(false);
    }
  });

  it('reads a run still in flight as a PREFIX, where index is still the epoch', () => {
    const live: TrainingSessionDoc = {
      status: 'TRAINING',
      n_epochs: 20,
      train_losses: [3.1, 2.9, 2.7],
      test_losses: [1.4, null, null],
    };
    const series = lossSeriesOf(live);
    expect(series.train.map((p) => p.epoch)).toEqual([0, 1, 2]);
    expect(series.val.map((p) => p.epoch)).toEqual([0]);
    // Reported, not hidden: the array is shorter than the request because the
    // run has not finished, and a caller may want to say so.
    expect(series.lengthMatchesRequest).toBe(false);
  });

  // The Cellpose trainer writes `epochs[]` after every epoch and the arrays
  // only at the end, so this is the curve of a run still training.
  it('reads the per-epoch entries of a run still training, which has no arrays yet', () => {
    const live: TrainingSessionDoc = {
      status: 'TRAINING',
      n_epochs: 10,
      epochs: [
        { epoch: 0, train_loss: 3.1, val_loss: null },
        { epoch: 1, train_loss: 2.9, val_loss: null },
        { epoch: 2, train_loss: 2.6, val_loss: null },
      ],
    };
    const series = lossSeriesOf(live);
    expect(series.train).toEqual([
      { epoch: 0, value: 3.1 },
      { epoch: 1, value: 2.9 },
      { epoch: 2, value: 2.6 },
    ]);
    expect(series.val).toEqual([]);
    expect(series.lengthMatchesRequest).toBe(false);
  });

  it('prefers the end-of-run arrays to the per-epoch entries', () => {
    const done: TrainingSessionDoc = {
      n_epochs: 2,
      train_losses: [1.0, 0.5],
      test_losses: [1.2, 0.7],
      epochs: [{ epoch: 0, train_loss: 9 }, { epoch: 1, train_loss: 9 }],
    };
    expect(lossSeriesOf(done).train.map((p) => p.value)).toEqual([1.0, 0.5]);
    expect(lossSeriesOf(done).val).toHaveLength(2);
  });

  it('drops a non-finite value instead of plotting it', () => {
    const broken: TrainingSessionDoc = {
      n_epochs: 4,
      train_losses: [1, Number.NaN, Number.POSITIVE_INFINITY, 4],
    };
    const series = lossSeriesOf(broken);
    // A NaN is not a measurement, and plotting one silently rescales the whole
    // axis. A real 0.0 loss IS a measurement and is kept, which the next case
    // pins.
    expect(series.train.map((p) => p.epoch)).toEqual([0, 3]);
  });

  it('keeps a real zero, which is not the same as an absent value', () => {
    const series = lossSeriesOf({ n_epochs: 2, train_losses: [0, 0.5] });
    expect(series.train).toEqual([
      { epoch: 0, value: 0 },
      { epoch: 1, value: 0.5 },
    ]);
  });
});

describe('elapsedSecondsOf', () => {
  it('prefers the service’s own elapsed_s', () => {
    expect(elapsedSecondsOf(MICROSAM_2)).toBe(457.8);
  });

  it('derives it from the timestamps when elapsed_s is absent', () => {
    expect(elapsedSecondsOf({ start_time: 100, end_time: 460 })).toBe(360);
  });

  it('says NOTHING for a run that never started', () => {
    // The real case: a failure during ingestion has created_at but no
    // start_time. Falling back to created_at would report queue time as
    // training time, which is a made-up duration on the most common failure.
    expect(elapsedSecondsOf(FAILED_INGEST)).toBeNull();
    expect(formatElapsed(elapsedSecondsOf(FAILED_INGEST))).toBeNull();
  });

  it('refuses a negative or nonsensical span', () => {
    expect(elapsedSecondsOf({ elapsed_s: -5 })).toBeNull();
    expect(elapsedSecondsOf({ start_time: 500, end_time: 100 })).toBeNull();
  });
});

describe('runsFromSessions', () => {
  const MAP: Record<string, TrainingSessionDoc> = {
    [CELLPOSE_50.session_id!]: CELLPOSE_50,
    [MICROSAM_2.session_id!]: MICROSAM_2,
    [FAILED_INGEST.session_id!]: FAILED_INGEST,
  };

  it('reads the MAP the service sends, not an array', () => {
    // The first probe of this API read `.sessions` off the map and got zero
    // rows, which looks exactly like an empty service rather than like a
    // wrong guess. Hence this case.
    const runs = runsFromSessions(MAP);
    expect(runs).toHaveLength(3);
    expect(runs.map((r) => r.sessionId)).toContain(CELLPOSE_50.session_id);
  });

  it('orders newest first by created_at', () => {
    const runs = runsFromSessions(MAP);
    expect(runs.map((r) => r.sessionId)).toEqual([
      FAILED_INGEST.session_id,
      MICROSAM_2.session_id,
      CELLPOSE_50.session_id,
    ]);
  });

  it('sorts a run with no timestamp LAST, not first', () => {
    const runs = runsFromSessions({ ...MAP, orphan: { session_id: 'orphan', status: 'COMPLETED' } });
    expect(runs[runs.length - 1].sessionId).toBe('orphan');
  });

  it('accepts an array too, rather than crashing on the wrong container', () => {
    const runs = runsFromSessions([CELLPOSE_50, MICROSAM_2]);
    expect(runs.map((r) => r.sessionId)).toEqual([MICROSAM_2.session_id, CELLPOSE_50.session_id]);
  });

  it('survives null, an empty map, and a map holding junk', () => {
    expect(runsFromSessions(null)).toEqual([]);
    expect(runsFromSessions({})).toEqual([]);
    expect(runsFromSessions({ a: null as any, b: 'nope' as any })).toEqual([]);
  });

  it('carries the fields the list and the actions need', () => {
    const [, , cellpose] = runsFromSessions(MAP);
    expect(cellpose.outcome).toBe('completed');
    expect(cellpose.checkpointAvailable).toBe(true);
    expect(cellpose.backend).toBe('cellpose');
    expect(cellpose.elapsedSeconds).toBe(1000);
    expect(cellpose.nTrainInputs).toBe(4);
  });

  it('reports no checkpoint unless the service said TRUE', () => {
    // Serve and Export key off this, so an absent field must not read as
    // available: a missing key on an older worker would otherwise offer a
    // checkpoint that is not there. Measured false on the failures and present
    // on all 139 completed runs.
    expect(runsFromSessions({ a: { status: 'COMPLETED' } })[0].checkpointAvailable).toBe(false);
    expect(runsFromSessions({ a: { checkpoint_available: null } })[0].checkpointAvailable).toBe(false);
    expect(
      runsFromSessions({ a: { checkpoint_available: 'yes' as any } })[0].checkpointAvailable,
    ).toBe(false);
  });

  it('carries the failure message, which is the commonest thing in the list', () => {
    const [failed] = runsFromSessions(MAP);
    expect(failed.outcome).toBe('failed');
    expect(failed.message).toMatch(/no training pairs with foreground labels/i);
  });
});

describe('runsForDataset', () => {
  // The service keeps every run from every dataset: 261 of them, from August
  // on. A page showing "this dataset's runs" that forgot to filter would list
  // somebody else's work, and one that filtered wrongly would silently list
  // nothing, which looks exactly like a dataset that has never trained.
  const MIXED = {
    a: { ...CELLPOSE_50, label: 'my-dataset/cells' },
    b: { ...MICROSAM_2, label: 'other-dataset/cells' },
    c: { ...FAILED_INGEST, label: 'my-dataset/nuclei' },
    d: { ...MICROSAM_2, session_id: 'no-label', label: null, created_at: 1 },
  };

  it('keeps every label under this alias and nothing else', () => {
    const runs = runsForDataset(MIXED, 'my-dataset');
    expect(runs.map((r) => r.label)).toEqual(['my-dataset/nuclei', 'my-dataset/cells']);
  });

  it('is not fooled by an alias that is a PREFIX of another', () => {
    // 'my-dataset' must not match 'my-dataset-2/cells'. The trailing slash is
    // what does that, and it is the whole reason the prefix is a function.
    const runs = runsForDataset({ x: { ...CELLPOSE_50, label: 'my-dataset-2/cells' } }, 'my-dataset');
    expect(runs).toEqual([]);
  });

  it('drops a run with no label rather than guessing it belongs here', () => {
    expect(runsForDataset(MIXED, 'my-dataset').map((r) => r.sessionId)).not.toContain('no-label');
  });

  it('still sorts newest first within the dataset', () => {
    const runs = runsForDataset(MIXED, 'my-dataset');
    expect(runs[0].createdAt).toBeGreaterThan(runs[1].createdAt!);
  });
});

describe('countByOutcome', () => {
  it('counts every outcome, including the zeros', () => {
    const counts = countByOutcome(runsFromSessions({ a: CELLPOSE_50, b: FAILED_INGEST }));
    expect(counts).toEqual({ completed: 1, failed: 1, stopped: 0, running: 0, unknown: 0 });
  });
});

describe('formatElapsed', () => {
  it('reads as a duration a person would say', () => {
    expect(formatElapsed(42)).toBe('42 s');
    expect(formatElapsed(60)).toBe('1 min');
    expect(formatElapsed(258)).toBe('4 min 18 s');
    expect(formatElapsed(1000)).toBe('16 min');
    expect(formatElapsed(3600)).toBe('1 h');
    expect(formatElapsed(5400)).toBe('1 h 30 min');
  });

  it('drops the seconds above ten minutes', () => {
    // 22 minutes to the second implies a precision the number does not have,
    // and the reader is deciding whether to wait.
    expect(formatElapsed(1322.2)).toBe('22 min');
  });

  it('says nothing rather than "0 s" when there is nothing to say', () => {
    expect(formatElapsed(null)).toBeNull();
    expect(formatElapsed(Number.NaN)).toBeNull();
    expect(formatElapsed(-1)).toBeNull();
  });
});

describe('annotationLabelOf', () => {
  // The wire label is `<alias>/<annotation label>` and the two are easy to
  // confuse, because one contains the other. Handing the whole thing to the
  // broker asks for a label called "annotation-abc/cells", which exists
  // nowhere: the split lookup comes back empty and an annotate link opens on a
  // label the dataset does not have. Nothing failed loudly; the actions simply
  // did the wrong thing.
  const run = (label: string | null) =>
    runsFromSessions([
      { session_id: 's', status: 'COMPLETED', checkpoint_available: true, label } as any,
    ])[0];

  it('strips the dataset prefix', () => {
    expect(annotationLabelOf(run('annotation-abc/cells'), 'annotation-abc')).toBe('cells');
  });

  it('keeps a slash INSIDE the annotation label', () => {
    expect(annotationLabelOf(run('annotation-abc/a/b'), 'annotation-abc')).toBe('a/b');
  });

  it('refuses a run belonging to another dataset', () => {
    // Returning the raw label here would let a caller act on a run that is not
    // this dataset's, which is worse than offering no action.
    expect(annotationLabelOf(run('annotation-other/cells'), 'annotation-abc')).toBeNull();
  });

  it('refuses a label with no annotation part, and a missing one', () => {
    expect(annotationLabelOf(run('annotation-abc/'), 'annotation-abc')).toBeNull();
    expect(annotationLabelOf(run(null), 'annotation-abc')).toBeNull();
  });
});

describe('waitingSecondsOf', () => {
  const NOW = 1_795_000_000;
  const running = (extra: Record<string, unknown>) =>
    runsFromSessions([
      { session_id: 's', status: 'PREPARING', checkpoint_available: false, ...extra } as any,
    ])[0];

  it('measures the wait of a run that has not begun training', () => {
    expect(waitingSecondsOf(running({ created_at: NOW - 600 }), NOW)).toBe(600);
  });

  it('is null once the run HAS started', () => {
    // Then the elapsed time is the real number and this one would double-count
    // the queue.
    expect(waitingSecondsOf(running({ created_at: NOW - 600, start_time: NOW - 500 }), NOW)).toBeNull();
    expect(waitingSecondsOf(running({ created_at: NOW - 600, elapsed_s: 30 }), NOW)).toBeNull();
  });

  it('is null for anything terminal', () => {
    const done = runsFromSessions([
      { session_id: 's', status: 'FAILED', checkpoint_available: false, created_at: NOW - 600 } as any,
    ])[0];
    expect(waitingSecondsOf(done, NOW)).toBeNull();
  });

  it('is null rather than negative when the clocks disagree', () => {
    // The service's created_at and the browser's clock are not the same clock.
    expect(waitingSecondsOf(running({ created_at: NOW + 120 }), NOW)).toBeNull();
  });

  it('is null with no created_at to measure from', () => {
    expect(waitingSecondsOf(running({}), NOW)).toBeNull();
  });
});

describe('phaseLabelOf', () => {
  it('makes the worker\'s own status readable', () => {
    expect(phaseLabelOf('PREPARING')).toBe('Preparing');
    expect(phaseLabelOf('BUILDING_ENV')).toBe('Building env');
  });

  it('shows a status this build has never heard of rather than nothing', () => {
    // A table would drop the new one silently, which is the opposite of what
    // the user needs while waiting.
    expect(phaseLabelOf('SOMETHING_NEW')).toBe('Something new');
  });

  it('falls back to a word when there is no status at all', () => {
    expect(phaseLabelOf(null)).toBe('Starting');
    expect(phaseLabelOf('   ')).toBe('Starting');
  });
});
