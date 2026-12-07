/**
 * The decisions the training page's two short lists are made of.
 *
 * Everything here is a pure function, and that is the reason it exists as a
 * separate file: the picker that renders these answers cannot be mounted
 * without a server and a Hypha discovery round-trip, so the previous version of
 * this surface, a free-text service id, had no test at all. These are the parts
 * that can be wrong silently.
 */

import {
  ALLOW_LISTED_TRAINERS,
  siteOfServiceId,
  TRAINER_APP_ID,
  TRAINING_SITES,
  trainerForBackend,
  trainersFor,
} from './trainingAllowList';
import {
  DEFAULT_TRAINING_SERVICE_ID,
  getEffectiveTrainingServiceId,
  getPinnedTrainingServiceId,
  publishTrainingWorkers,
  setTrainingServiceOverride,
  setTrainingSitePreference,
} from '../../utils/trainingServicePin';
import { replicasBySite } from '../../hooks/useTrainingWorkers';
import { lengthForEpochs, TRAINING_LENGTHS } from './trainingLength';
import { recentRunsForMyDatasets } from '../../utils/recentTrainingRuns';
import {
  formatRunConfigValue,
  patchClampNote,
  RUN_CONFIG_LABELS,
  runConfigLabel,
} from '../../utils/runConfigDisplay';

describe('the trainer allow-list', () => {
  it('offers the allow-listed trainers the service actually reports', () => {
    const trainers = trainersFor(['microsam', 'microsam', 'cellpose']);
    expect(trainers.map((t) => t.id)).toEqual(['microsam', 'cellpose']);
  });

  it('does NOT offer an allow-listed trainer with no base model behind it', () => {
    // A name with nothing under it is worse than an absent name: the user
    // clicks it and the model list is empty, with no reason given.
    const trainers = trainersFor(['cellpose']);
    expect(trainers.map((t) => t.id)).toEqual(['cellpose']);
  });

  it('offers a backend it has never heard of, under its own key', () => {
    // The "plus any registered plugin" half of the review. A plugin whose
    // backend is not in the written list must still be reachable, because
    // invisible is the one outcome a plugin author cannot debug.
    const trainers = trainersFor(['microsam', 'nnunet']);
    expect(trainers.map((t) => t.id)).toEqual(['microsam', 'nnunet']);
    const plugin = trainers.find((t) => t.id === 'nnunet')!;
    expect(plugin.backends).toEqual(['nnunet']);
    expect(plugin.about).toContain('nnunet');
  });

  it('does not list one plugin backend twice, however many models report it', () => {
    // `backends` arrives as one entry per MODEL, so duplicates are the norm
    // rather than the exception.
    const trainers = trainersFor(['nnunet', 'nnunet', 'nnunet']);
    expect(trainers).toHaveLength(1);
  });

  it('maps a model back to the trainer that trains it', () => {
    const trainers = trainersFor(['microsam', 'cellpose']);
    expect(trainerForBackend(trainers, 'cellpose')?.id).toBe('cellpose');
    expect(trainerForBackend(trainers, undefined)).toBeNull();
    expect(trainerForBackend(trainers, 'nothing')).toBeNull();
  });

  it('offers TWO trainers, not three, because the third does not exist', () => {
    // The review named micro-SAM automatic and micro-SAM interactive as
    // separate choices. The deployed trainer takes `model_type` as its only
    // selector and passes `with_segmentation_decoder=True` unconditionally, so
    // one micro-SAM run trains both and a third button would do nothing.
    // Pinned so that adding a trainer is a decision rather than a slip.
    expect(ALLOW_LISTED_TRAINERS.map((t) => t.id)).toEqual(['microsam', 'cellpose']);
  });

  it('gives every trainer something to show behind the info button', () => {
    for (const trainer of ALLOW_LISTED_TRAINERS) {
      expect(trainer.name.length).toBeGreaterThan(0);
      expect(trainer.about.length).toBeGreaterThan(20);
      expect(trainer.backends.length).toBeGreaterThan(0);
    }
  });
});

describe('the training-site allow-list', () => {
  it('reads the site out of a fully qualified deployment id', () => {
    const site = siteOfServiceId(
      'bioimage-io/bioengine-worker-denbi-bf49d4656-7lkzb-ffe7cb01:model-finetune',
    );
    expect(site?.id).toBe('denbi');
  });

  it('matches on the CLIENT, not on the whole string', () => {
    // The service name is attacker-free but not site-free: a workspace or an
    // app id containing a site name must not be read as that site.
    expect(siteOfServiceId('bioimage-io/some-client:bioengine-worker-kth-thing')).toBeNull();
    expect(siteOfServiceId('bioengine-worker-kth-x/other-client:model-finetune')).toBeNull();
  });

  it('refuses a worker this page does not name', () => {
    // The whole point of an allow-list. A worker in a user's own workspace is
    // reachable only through the developer override under Advanced.
    expect(siteOfServiceId('someone-else/their-worker-abc:model-finetune')).toBeNull();
  });

  it('names the trainer application exactly, not by prefix', () => {
    // `model-finetune-soup` runs on the same worker with a different API, and
    // a prefix match would have offered it as a place to send a run.
    expect(TRAINER_APP_ID).toBe('model-finetune');
    expect('model-finetune-soup'.startsWith(TRAINER_APP_ID)).toBe(true);
    expect('model-finetune-soup' === TRAINER_APP_ID).toBe(false);
  });

  it('can turn a site off without removing it', () => {
    // The flag is the switch the review asked for. Every site carries one, so
    // "stop sending runs here" is one word rather than a code change.
    for (const site of TRAINING_SITES) {
      expect(typeof site.trains).toBe('boolean');
      expect(site.clientPrefix.endsWith('-')).toBe(true);
      expect(site.about.length).toBeGreaterThan(10);
    }
  });
});

describe('the training-length control', () => {
  it('maps each named length to its own epoch count', () => {
    const epochs = TRAINING_LENGTHS.map((l) => l.epochs);
    expect(new Set(epochs).size).toBe(epochs.length);
    expect(epochs).toEqual([...epochs].sort((a, b) => a - b));
  });

  it('recognises a count that is one of the three', () => {
    expect(lengthForEpochs(5)?.id).toBe('short');
    expect(lengthForEpochs('20')?.id).toBe('standard');
    expect(lengthForEpochs(50)?.id).toBe('long');
  });

  it('does NOT snap a count that is none of them', () => {
    // The Advanced fold still holds the epoch field, so 7 is reachable.
    // Reporting it as "Short" would be the page overruling what it was told,
    // and the page shows the raw number for exactly this case.
    expect(lengthForEpochs(7)).toBeNull();
    expect(lengthForEpochs(21)).toBeNull();
  });

  it('treats an empty or unreadable value as no selection', () => {
    expect(lengthForEpochs('')).toBeNull();
    expect(lengthForEpochs(null)).toBeNull();
    expect(lengthForEpochs(undefined)).toBeNull();
    expect(lengthForEpochs('auto')).toBeNull();
  });
});

describe('the landing page attributes runs to datasets', () => {
  const sessions = {
    a: { session_id: 'a', label: 'mine-1/cells', created_at: 300, status: 'COMPLETED' },
    b: { session_id: 'b', label: 'someone-else/cells', created_at: 400, status: 'COMPLETED' },
    c: { session_id: 'c', label: 'mine-2/nuclei', created_at: 200, status: 'TRAINING' },
    d: { session_id: 'd', label: null, created_at: 500, status: 'FAILED' },
  };

  it('shows only runs tagged with one of this user’s datasets', () => {
    // THE WHOLE OF THE PRIVACY BEHAVIOUR. The trainer keeps every run from
    // every user on that replica and returns the lot, so a landing page that
    // did not filter would list strangers' runs. `b` and `d` must not appear.
    const recent = recentRunsForMyDatasets(sessions, ['mine-1', 'mine-2']);
    expect(recent.map((r) => r.run.sessionId)).toEqual(['a', 'c']);
  });

  it('keeps the newest first and splits the tag into dataset and label', () => {
    const recent = recentRunsForMyDatasets(sessions, ['mine-1', 'mine-2']);
    expect(recent[0]).toMatchObject({ alias: 'mine-1', annotationLabel: 'cells' });
    expect(recent[1]).toMatchObject({ alias: 'mine-2', annotationLabel: 'nuclei' });
  });

  it('does not match a dataset whose alias is a PREFIX of another', () => {
    // `mine` must not collect `mine-1/cells`. The prefix is the alias AND a
    // slash, which is what makes that safe, and this pins it.
    const recent = recentRunsForMyDatasets(sessions, ['mine']);
    expect(recent).toEqual([]);
  });

  it('caps the list rather than becoming a second runs page', () => {
    const many: Record<string, any> = {};
    for (let i = 0; i < 20; i += 1) {
      many[`s${i}`] = { session_id: `s${i}`, label: 'mine-1/cells', created_at: i };
    }
    expect(recentRunsForMyDatasets(many, ['mine-1'])).toHaveLength(5);
    expect(recentRunsForMyDatasets(many, ['mine-1'], 2)).toHaveLength(2);
  });

  it('survives a label with a trailing slash and nothing after it', () => {
    const odd = { x: { session_id: 'x', label: 'mine-1/', created_at: 1 } };
    const recent = recentRunsForMyDatasets(odd, ['mine-1']);
    expect(recent).toHaveLength(1);
    expect(recent[0].annotationLabel).toBeNull();
  });
});

describe('a run’s configuration is shown in words', () => {
  it('names every field the trainer will disclose', () => {
    // The trainer projects a run's params through an allow-list of exactly
    // these twelve, so there is no excuse for any of them rendering as a wire
    // key. Listed here rather than counted, so adding one server-side shows up
    // as a named failure.
    for (const key of [
      'model_type',
      'n_epochs',
      'batch_size',
      'learning_rate',
      'diam_mean',
      'val_fraction',
      'n_samples',
      'train_tile_size',
      'patch_shape',
      'metrics',
      'resume_session_id',
      'pool_provenance',
    ]) {
      expect(RUN_CONFIG_LABELS[key]).toBeDefined();
      // The defect was underscore-stripping passing for a translation.
      expect(RUN_CONFIG_LABELS[key]).not.toBe(key.replace(/_/g, ' '));
    }
  });

  it('is the three the click-through named, specifically', () => {
    expect(runConfigLabel('diam_mean')).toBe('Expected object diameter');
    expect(runConfigLabel('n_epochs')).toBe('Epochs');
    expect(runConfigLabel('metrics')).toBe('Metrics');
  });

  it('still renders a field added server-side rather than dropping it', () => {
    expect(runConfigLabel('some_new_knob')).toBe('some new knob');
  });

  it('never prints [object Object] at a reader', () => {
    // `metrics` is the allow-listed field that can hold one.
    const text = formatRunConfigValue({ loss: 0.12, dice: 0.9 });
    expect(text).not.toContain('[object Object]');
    expect(text).toContain('0.12');
    expect(formatRunConfigValue([152, 512])).toBe('152 x 512');
    expect(formatRunConfigValue(5)).toBe('5');
  });

  it('explains a training patch smaller than the one requested', () => {
    // "patch shape 152 x 512" with 512 requested, and nothing saying why.
    const note = patchClampNote({ patch_shape: [152, 512] });
    expect(note).toMatch(/clamped to the smallest image/i);
    expect(note).toMatch(/smaller than/i);
  });

  it('says nothing about clamping when there is no patch to annotate', () => {
    // A Cellpose run carries no patch_shape, and a note about a field that is
    // not on screen is noise.
    expect(patchClampNote({ n_epochs: 5 })).toBeNull();
    expect(patchClampNote(null)).toBeNull();
    expect(patchClampNote({ patch_shape: null })).toBeNull();
  });
});

describe('which replica a training call actually resolves to', () => {
  // THE ONLY BEHAVIOURAL TEST OF THIS RESOLUTION, and it exists because the
  // source-text arms next door cannot see the defect a review found here. They
  // can assert that a line is present; they cannot assert that the candidate
  // set is the allow-list. A mutant that keeps the shape and widens the set
  // (`Object.keys({...WORKER_BY_SITE, any: DEFAULT_TRAINING_SERVICE_ID})`)
  // passes every regex and sends runs to a site that does not train. These
  // tests call the function and look at what comes back.
  const DENBI = 'bioimage-io/bioengine-worker-denbi-aaa-bbb-ccc:model-finetune';
  const BERZ = 'bioimage-io/bioengine-worker-berzelius-ddd-eee-fff:model-finetune';

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    publishTrainingWorkers({});
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    publishTrainingWorkers({});
  });

  it('falls back to the app name only while discovery has published nothing', () => {
    // Not a start path: status polling and session listing run before the
    // first discovery answer arrives, and refusing to resolve would break
    // them. The start BUTTON is gated separately, in Finetune.
    expect(getEffectiveTrainingServiceId()).toBe(DEFAULT_TRAINING_SERVICE_ID);
  });

  it('never resolves the load-balanced app name once a site is known to train', () => {
    // The whole finding in one assertion. A user who has clicked no chip is
    // the ordinary case, and this is where the allow-list used to stop being
    // enforced: the unqualified name picks among EVERY replica of the app.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    const seen = new Set<string>();
    for (let i = 0; i < 300; i += 1) seen.add(getEffectiveTrainingServiceId());
    expect(seen.has(DEFAULT_TRAINING_SERVICE_ID)).toBe(false);
    [...seen].forEach((id) => expect([DENBI, BERZ]).toContain(id));
    // This assertion USED TO BE `expect(seen.size).toBe(2)`, and it was the
    // defect written down as a requirement. A review found that layer 3 drew a
    // new replica on every call, which destroyed the session affinity this
    // module exists for: 16 of 20 follow-up calls after a start reached the
    // other replica. Two ids across 300 calls was the symptom, and the test
    // demanded it, so the suite could only have gone red if the bug were fixed.
    //
    // The property that is actually wanted is the opposite one, and it is
    // asserted here rather than only in the affinity test below, because this
    // is the test whose name says what the draw is for.
    expect(seen.size).toBe(1);
  });

  it('draws layer 3 ONCE per tab, so every later call reaches the same replica', () => {
    // R4-1. What would have made the defect red, in the review's own words: a
    // test that publishes two sites and asserts repeated calls agree.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    const first = getEffectiveTrainingServiceId();
    for (let i = 0; i < 50; i += 1) expect(getEffectiveTrainingServiceId()).toBe(first);
  });

  it('keeps layer 3 stable when discovery REPLACES the replica behind the drawn site', () => {
    // The stickiness must not become a pinned pod id. It remembers the SITE,
    // so a restart that swaps the replica is followed rather than fought.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    const first = getEffectiveTrainingServiceId();
    const site = first === DENBI ? 'denbi' : 'berzelius';
    const other = first === DENBI ? 'berzelius' : 'denbi';
    const moved = `${first}-restarted`;
    publishTrainingWorkers({ [site]: [moved], [other]: [first === DENBI ? BERZ : DENBI] });
    expect(getEffectiveTrainingServiceId()).toBe(moved);
  });

  it('redraws layer 3 when the drawn site stops having a replica at all', () => {
    // The inverse of the test above: remembering a site must not outlive the
    // site. Otherwise the resolution returns undefined and the call throws.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    const first = getEffectiveTrainingServiceId();
    const survivor = first === DENBI ? BERZ : DENBI;
    const survivorSite = first === DENBI ? 'berzelius' : 'denbi';
    publishTrainingWorkers({ [survivorSite]: [survivor] });
    expect(getEffectiveTrainingServiceId()).toBe(survivor);
  });

  it('sends the run to the site the user named, not to a random allow-listed one', () => {
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    setTrainingSitePreference('berzelius');
    // Prime layer 3's remembered draw to the OTHER site, AFTER setting the
    // preference (which clears it). Without this the case can pass by luck:
    // if layer 2 were broken, layer 3 would draw at random and roughly half
    // the runs would remember 'berzelius' and return BERZ for all 50 calls.
    // Measured, not supposed: a mutant disabling layer 2 was caught on one run
    // of the mutation harness and not on the next, which is what a vacuous
    // pass looks like from the outside.
    window.sessionStorage.setItem('bioimage_training_auto_site', 'denbi');
    for (let i = 0; i < 50; i += 1) expect(getEffectiveTrainingServiceId()).toBe(BERZ);
  });

  it('resolves a named site to its CURRENT replica, so a pod id cannot go stale', () => {
    // R3-2 behaviourally: the click persists 'berzelius', and the replica is
    // looked up fresh. Replacing the replica is what a restart or a redeploy
    // does, and the next call has to follow it.
    publishTrainingWorkers({ berzelius: [BERZ] });
    setTrainingSitePreference('berzelius');
    expect(getEffectiveTrainingServiceId()).toBe(BERZ);
    const AFTER_RESTART = 'bioimage-io/bioengine-worker-berzelius-zzz-yyy-xxx:model-finetune';
    publishTrainingWorkers({ berzelius: [AFTER_RESTART] });
    expect(getEffectiveTrainingServiceId()).toBe(AFTER_RESTART);
    // And what persisted is the site, never the pod.
    expect(window.localStorage.getItem('bioimage_training_site')).toBe('berzelius');
    expect(JSON.stringify(window.localStorage)).not.toContain('aaa-bbb-ccc');
    expect(JSON.stringify(window.localStorage)).not.toContain('ddd-eee-fff');
  });

  it('stays inside the allow-list when the named site stops serving', () => {
    // Berzelius drains. The preference is kept (it may come back), but the run
    // must not escape to an unlisted replica in the meantime.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    setTrainingSitePreference('berzelius');
    publishTrainingWorkers({ denbi: [DENBI] });
    for (let i = 0; i < 50; i += 1) expect(getEffectiveTrainingServiceId()).toBe(DENBI);
    expect(window.localStorage.getItem('bioimage_training_site')).toBe('berzelius');
  });

  it('lets the Advanced override win over a named site and over the allow-list', () => {
    const MINE = 'my-workspace/my-client:model-finetune';
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    setTrainingSitePreference('berzelius');
    setTrainingServiceOverride(MINE);
    for (let i = 0; i < 50; i += 1) expect(getEffectiveTrainingServiceId()).toBe(MINE);
  });

  it('drops the replica pin whenever the target changes', () => {
    // Or the next call trains where the user just said not to: the pin is a
    // fully qualified replica of the PREVIOUS target.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', DENBI);
    // The base holds the user's DECLARED target, not a replica id. It held a
    // replica id until R4-2, and that is what made a reload discard the pin.
    window.sessionStorage.setItem('bioimage_pinned_training_service_base', 'auto');
    setTrainingSitePreference('berzelius');
    expect(window.sessionStorage.getItem('bioimage_pinned_microsam_training_service_id')).toBeNull();
  });

  it('HONOURS a pin on a page where discovery has published nothing', () => {
    // R4-2, the regression, as a property of the pin rather than of a page.
    // The runs page does not mount discovery, so WORKER_BY_SITE is empty
    // there and the effective id falls to the unqualified default. While the
    // pin was keyed on the resolved replica, that mismatch threw the pin away
    // on every reload and the call fell through to `mode: 'random'` over EVERY
    // replica of the app, allow-listed or not. The user's declared target did
    // not change, so the pin must survive.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', DENBI);
    window.sessionStorage.setItem('bioimage_pinned_training_service_base', 'auto');
    publishTrainingWorkers({}); // the reload: discovery has not answered yet
    expect(getEffectiveTrainingServiceId()).toBe(DEFAULT_TRAINING_SERVICE_ID);
    expect(getPinnedTrainingServiceId()).toBe(DENBI);
  });

  it('still drops a pin taken under a DIFFERENT declared target', () => {
    // The other half, so the test above cannot be satisfied by never dropping
    // a pin at all. A pin taken while a site was named must not be reused once
    // the user clears that site, including when the change came from another
    // tab and so did not run through setTrainingSitePreference here.
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', BERZ);
    window.sessionStorage.setItem('bioimage_pinned_training_service_base', 'site:berzelius');
    expect(getPinnedTrainingServiceId()).toBeNull();
  });

  // ---- R5-1: a pin taken BEFORE discovery published ------------------------
  //
  // The replica serving an app that is NOT on the allow-list. Layer 4 can
  // return it, because `mode: 'random'` on the unqualified app name picks among
  // every replica serving that app in the workspace.
  const OUTSIDER = 'bioimage-io/bioengine-worker-somewhere-xxx-yyy-zzz:model-finetune';

  it('DROPS a pin taken before discovery published, once discovery says it is not allow-listed', () => {
    // The sequence the review measured, and it is the ordinary path rather
    // than an edge case: useTrainingCapabilities mounts ahead of
    // useTrainingWorkers, and the landing page, the runs page, the runs panel
    // and the dataset overview never mount discovery at all. So the first
    // resolution happens with an empty map, lands on whatever replica answers
    // the unqualified name, and stores it under the `auto` base. Discovery then
    // publishes, the base still matches, and the start reuses a replica that
    // was never in the allow-list: 103 of 300 trials.
    publishTrainingWorkers({}); // discovery has not answered yet
    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', OUTSIDER);
    window.sessionStorage.setItem('bioimage_pinned_training_service_base', 'auto');
    // While nothing is published there is no allow-list to check against, and
    // dropping the pin here is the runs-page regression. So it is HONOURED.
    expect(getPinnedTrainingServiceId()).toBe(OUTSIDER);

    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    // Now there is an allow-list, and the pin is not in it.
    expect(getPinnedTrainingServiceId()).toBeNull();
  });

  it('narrows a pre-discovery pin to the NAMED site, not merely to the allow-list', () => {
    // With 'berzelius' named, the review measured the start landing off
    // Berzelius in 186 of 300 trials while the page said "Starting on
    // Berzelius". Being somewhere in the allow-list is too weak once the user
    // has said which site.
    setTrainingSitePreference('berzelius');
    publishTrainingWorkers({});
    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', DENBI);
    window.sessionStorage.setItem('bioimage_pinned_training_service_base', 'site:berzelius');
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    // DENBI is allow-listed, so an allow-list-only check would keep it here.
    expect(getPinnedTrainingServiceId()).toBeNull();

    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', BERZ);
    expect(getPinnedTrainingServiceId()).toBe(BERZ);
  });

  it('keeps honouring an Advanced override pin, which the allow-list does not govern', () => {
    // The opposite property, so the two arms above cannot be satisfied by
    // refusing every pin that is not a discovered replica. An override is the
    // user naming a replica outright.
    const MINE = 'my-workspace/my-client:model-finetune';
    setTrainingServiceOverride(MINE);
    publishTrainingWorkers({ denbi: [DENBI], berzelius: [BERZ] });
    window.sessionStorage.setItem('bioimage_pinned_microsam_training_service_id', MINE);
    window.sessionStorage.setItem('bioimage_pinned_training_service_base', `override:${MINE}`);
    expect(getPinnedTrainingServiceId()).toBe(MINE);
  });

  // ---- a site with TWO replicas ---------------------------------------------
  //
  // The allow-list is per SITE and a pin is per REPLICA, and the map used to
  // hold one id per site. So a site's second replica was indistinguishable
  // from a replica outside the allow-list: the pin on the replica actually
  // running the session was discarded, the next resolution moved to the other
  // replica, and the status poll answered UNKNOWN for a run that was
  // progressing, because a fine-tuning checkpoint exists only on the replica
  // that produced it.
  //
  // Every site runs exactly one replica today, so these cases are hardening
  // against a second being added rather than a reported fault. What is not
  // hypothetical is the shape of the comparison.
  const DENBI_2 = 'bioimage-io/bioengine-worker-denbi-ggg-hhh-iii:model-finetune';
  const PIN_KEY = 'bioimage_pinned_microsam_training_service_id';
  const BASE_KEY = 'bioimage_pinned_training_service_base';
  const REPLICA_KEY = 'bioimage_training_auto_replica';

  it('HONOURS a pin on the second replica of a named site, in the order that dropped it', () => {
    // THE REPORTED SEQUENCE, with the list published in the order that used to
    // break it: the other replica FIRST, which is the one first-wins stored.
    setTrainingSitePreference('denbi'); // before the pin: it clears one
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'site:denbi');
    publishTrainingWorkers({ denbi: [DENBI_2, DENBI] });
    expect(getPinnedTrainingServiceId()).toBe(DENBI);
    // And it keeps honouring it, so the run is not handed to the other replica
    // on the next poll, which is the consequence this is about.
    for (let i = 0; i < 50; i += 1) expect(getPinnedTrainingServiceId()).toBe(DENBI);
  });

  it('honours a pin on EITHER replica of a named site, in EITHER published order', () => {
    // All four combinations, and the reason is a mutant rather than tidiness.
    //
    // The case above publishes `[DENBI_2, DENBI]`, and it was written while
    // `publishTrainingWorkers` sorted each list. Sorted, that stores
    // `[DENBI, DENBI_2]`, so the pinned id was the FIRST element and a mutant
    // reducing the check to `replicasOfSite(site)[0] === pinned` survived with
    // nothing red. The case read as a reproduction of the reported sequence
    // and was in fact blind to the property it names. The sort is gone, and
    // this case holds whichever replica is pinned and whichever order
    // discovery listed them in, so no later change to either can make it
    // vacuous again.
    for (const pinned of [DENBI, DENBI_2]) {
      for (const order of [[DENBI, DENBI_2], [DENBI_2, DENBI]]) {
        window.localStorage.clear();
        window.sessionStorage.clear();
        setTrainingSitePreference('denbi');
        window.sessionStorage.setItem(PIN_KEY, pinned);
        window.sessionStorage.setItem(BASE_KEY, 'site:denbi');
        publishTrainingWorkers({ denbi: order });
        expect(getPinnedTrainingServiceId()).toBe(pinned);
      }
    }
  });

  it('HONOURS a pin on the second replica when the user has named no site', () => {
    // The same claim on the other branch of the check. With no site named the
    // question is "is this pin one of the published replicas anywhere", and the
    // old code asked it against one id per site, so half the replicas of a
    // two-replica site answered no.
    window.sessionStorage.setItem(PIN_KEY, DENBI_2);
    window.sessionStorage.setItem(BASE_KEY, 'auto');
    publishTrainingWorkers({ denbi: [DENBI, DENBI_2], berzelius: [BERZ] });
    expect(getPinnedTrainingServiceId()).toBe(DENBI_2);
  });

  it('DROPS the pin once the site stops listing the pinned replica', () => {
    // The other half, or "membership" would be satisfied by never dropping a
    // pin again. A replica discovery no longer lists is gone, and keeping the
    // pin would send every call of this tab to a dead id.
    setTrainingSitePreference('denbi');
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'site:denbi');
    publishTrainingWorkers({ denbi: [DENBI, DENBI_2] });
    expect(getPinnedTrainingServiceId()).toBe(DENBI);
    publishTrainingWorkers({ denbi: [DENBI_2] }); // the pinned replica drained
    expect(getPinnedTrainingServiceId()).toBeNull();
  });

  it('still drops a replica of a site the user did NOT name, even when that site has two', () => {
    // Clause 2's third case at two replicas: membership must narrow to the
    // NAMED site's list, not to every published replica.
    setTrainingSitePreference('berzelius');
    window.sessionStorage.setItem(PIN_KEY, DENBI_2);
    window.sessionStorage.setItem(BASE_KEY, 'site:berzelius');
    publishTrainingWorkers({ denbi: [DENBI, DENBI_2], berzelius: [BERZ] });
    expect(getPinnedTrainingServiceId()).toBeNull();
  });

  it('treats a site published with NO replicas as not published at all', () => {
    // `Object.keys(WORKER_BY_SITE).length` is how this module asks whether
    // discovery has answered yet. A key mapping to an empty list would answer
    // yes while offering nothing to resolve: layer 3 would pick that site and
    // return undefined, and the pin check would measure every pin against an
    // allow-list with no members, dropping all of them. So such a key is not
    // stored.
    publishTrainingWorkers({ denbi: [] });
    expect(getEffectiveTrainingServiceId()).toBe(DEFAULT_TRAINING_SERVICE_ID);
    window.sessionStorage.setItem(PIN_KEY, OUTSIDER);
    window.sessionStorage.setItem(BASE_KEY, 'auto');
    expect(getPinnedTrainingServiceId()).toBe(OUTSIDER);
  });

  it('sticks to ONE replica of a named site across calls, rather than alternating', () => {
    // The affinity half. Choosing among a site's replicas on every call would
    // cost exactly what layer 3's remembered site already cost once: a review
    // measured 16 of 20 follow-up calls after a start reaching the other
    // replica, and a checkpoint exists only where it was produced.
    publishTrainingWorkers({ denbi: [DENBI, DENBI_2] });
    setTrainingSitePreference('denbi');
    const first = getEffectiveTrainingServiceId();
    expect([DENBI, DENBI_2]).toContain(first);
    for (let i = 0; i < 50; i += 1) expect(getEffectiveTrainingServiceId()).toBe(first);
  });

  it('can reach EITHER replica of a named site, so a second replica is not dead capacity', () => {
    // The inverse, and it is NOT the mistake the 'never resolves the
    // load-balanced app name' case warns about. That one asserts one id across
    // 300 calls IN ONE TAB, because stickiness is the point. This clears the
    // remembered replica between draws, which is what a new tab does, so it
    // asks a different question: adding a replica to a site must add capacity
    // something can reach, rather than one that no tab ever picks.
    publishTrainingWorkers({ denbi: [DENBI, DENBI_2] });
    setTrainingSitePreference('denbi');
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      window.sessionStorage.removeItem(REPLICA_KEY); // a fresh tab
      seen.add(getEffectiveTrainingServiceId());
    }
    expect(seen.size).toBe(2);
  });

  it('follows the site when the remembered replica stops being listed', () => {
    // The resolution's own version of the drop above: a restart replaces one
    // replica of a two-replica site. Remembering a replica must not outlive it.
    publishTrainingWorkers({ denbi: [DENBI, DENBI_2] });
    setTrainingSitePreference('denbi');
    const first = getEffectiveTrainingServiceId();
    const survivor = first === DENBI ? DENBI_2 : DENBI;
    publishTrainingWorkers({ denbi: [survivor] });
    for (let i = 0; i < 50; i += 1) expect(getEffectiveTrainingServiceId()).toBe(survivor);
    // And the remembered replica is SESSION-scoped, so no pod id is persisted
    // across reloads the way a site preference is.
    expect(JSON.stringify(window.localStorage)).not.toContain('ggg-hhh-iii');
    expect(JSON.stringify(window.localStorage)).not.toContain('aaa-bbb-ccc');
  });

  it('publishes EVERY replica of a site, not the first one that answered', () => {
    // What discovery hands the resolution, at the only point of it that can be
    // tested: the hook needs a Hypha round-trip to mount, so while this was an
    // inline `reduce` the strongest available assertion was that the file
    // mentioned `publishTrainingWorkers`, which the one-per-site version did
    // too.
    const denbi = TRAINING_SITES.find((s) => s.id === 'denbi')!;
    const berzelius = TRAINING_SITES.find((s) => s.id === 'berzelius')!;
    expect(
      replicasBySite([
        { serviceId: DENBI, site: denbi },
        { serviceId: DENBI_2, site: denbi },
        { serviceId: BERZ, site: berzelius },
      ]),
    ).toEqual({ denbi: [DENBI, DENBI_2], berzelius: [BERZ] });
  });

  it('ignores a duplicate and a blank entry in a published replica list', () => {
    // A duplicate would double one replica's share of the draw, and a blank
    // would resolve to an id `getService` cannot use.
    publishTrainingWorkers({ denbi: [DENBI, DENBI, '   ', DENBI_2] });
    setTrainingSitePreference('denbi');
    for (let i = 0; i < 50; i += 1) {
      window.sessionStorage.removeItem(REPLICA_KEY);
      expect([DENBI, DENBI_2]).toContain(getEffectiveTrainingServiceId());
    }
  });
});
