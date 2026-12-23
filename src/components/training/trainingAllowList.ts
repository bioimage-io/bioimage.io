/**
 * WHICH TRAINERS AND WHICH WORKERS this page offers, by name.
 *
 * Why a config file, and why only one
 * -----------------------------------
 * A click-through found the trainer and the worker chosen through a single
 * free-text field holding a Hypha service id
 * (`bioimage-io/bioengine-worker-denbi-bf49d4656-7lkzb-ffe7cb01:model-finetune`).
 * That is a control built for whoever deployed the service, not for the person
 * with the annotations: it cannot be guessed, it cannot be checked, and a typo
 * fails minutes later as "Service not found".
 *
 * The review was two short lists by name, read from the training app once it
 * exposes them, and until then one small config file so the switch is one
 * line. This is that file. Nothing else in the page decides what is offered.
 *
 * THE WORKER LIST IS NOT A LIST OF WORKERS. It is a POLICY, and the difference
 * is the whole design. Which workers exist, and which of them are serving the
 * trainer right now, is discovered live (`hooks/useTrainingWorkers.ts`); this
 * file only says which sites are ALLOWED to receive a training run. The page
 * offers the intersection. So a site that is listed here but not running the
 * trainer is simply not offered, and a worker that appears tomorrow is offered
 * the moment it registers, with no release.
 *
 * That split was forced by a measurement. The review named Berzelius and KTH
 * as the training sites and de.NBI as not one. Measured on 2026-12-07 over the
 * same anonymous HTTP route the BioEngine pages use, de.NBI was the only worker
 * in the workspace running `model-finetune` at all; KTH was running
 * annotation-broker, omezarr-view and model-runner, and no Berzelius worker was
 * registered. A hardcoded list would have offered two sites that do not exist
 * and hidden the only one that can train.
 */

/** The BioEngine application that serves training. One, today. */
export const TRAINER_APP_ID = 'model-finetune';

/** The workspace the public trainers are registered in. */
export const TRAINER_WORKSPACE = 'bioimage-io';

/**
 * One training method the user picks by name.
 *
 * A "trainer" here is a METHOD, not a service: every method below is served by
 * the same `model-finetune` application, and what distinguishes them is which
 * family of base models they fine-tune. `backends` are the `backend` values
 * `get_training_capabilities` reports per model, which is what ties a choice
 * here to the base models offered beside it.
 */
export interface TrainerOption {
  id: string;
  /** What the user reads. */
  name: string;
  /** One sentence, behind the info button, never on the page. */
  about: string;
  /** Capability `backend` keys this method covers. */
  backends: string[];
}

/**
 * Today's allow-list.
 *
 * TWO, not three. The review named "micro-SAM automatic" and "micro-SAM
 * interactive" as separate trainers; the deployed service has no such switch,
 * and offering one would be a control that does nothing. Measured in the
 * trainer's own source: `start_training` takes `model_type` as its only
 * selector ("vit_* -> micro-sam (AIS decoder); 'cpsam' -> Cellpose-SAM,
 * 'cpdino'/'cpdino-vitb' -> Cellpose-DINO"), and the micro-SAM worker passes
 * `with_segmentation_decoder=True` unconditionally at both of its call sites.
 * One micro-SAM run trains the automatic decoder and the interactive weights
 * together, so "automatic or interactive" is a question about how the result is
 * USED, not about how it is trained.
 */
export const ALLOW_LISTED_TRAINERS: TrainerOption[] = [
  {
    id: 'microsam',
    name: 'micro-SAM',
    about:
      'Fine-tunes Segment Anything for microscopy. One run produces a model you can use automatically on a whole image and interactively with clicks and boxes. Good for cells, nuclei and EM organelles.',
    backends: ['microsam'],
  },
  {
    id: 'cellpose',
    name: 'Cellpose-SAM',
    about:
      'Fine-tunes Cellpose, including the Cellpose-SAM and Cellpose-DINO backbones. Good for cell and nucleus outlines when you want a model that segments without prompts.',
    backends: ['cellpose'],
  },
];

/**
 * The trainers to offer for a capabilities response: the ones named above that
 * the service reports. A backend this page has no name for is not offered,
 * because nothing here could tell a reader what they would be picking.
 *
 * @param backends Every `backend` the trainer reported, in any order.
 */
export function trainersFor(backends: string[]): TrainerOption[] {
  const seen = new Set(backends);
  // An allow-listed trainer whose backend the service does not report is not
  // offered either: it would be a name with no base model under it.
  return ALLOW_LISTED_TRAINERS.filter((t) => t.backends.some((b) => seen.has(b)));
}

/** Whether a run made by this backend can be continued from this page. Older runs name none. */
export function isListedBackend(backend: string | null | undefined): boolean {
  return !backend || ALLOW_LISTED_TRAINERS.some((t) => t.backends.includes(backend));
}

/**
 * A base model as a reader sees it. The prompts-only trainer marks its models
 * with a suffix of its own, which the trainer's name already says.
 */
export function modelTypeText(modelType: string): string {
  return modelType.replace(/-interactive$/, '');
}

/**
 * What a reader calls the trainer of a past run, or null when this page has no
 * name for it. Wider than the list above: a run made elsewhere still shows.
 */
export function trainerNameOf(backend: string | null | undefined): string | null {
  switch (backend) {
    case 'microsam':
      return 'micro-SAM';
    case 'microsam-interactive':
      return 'micro-SAM (prompts only)';
    // Not "Cellpose-SAM": the same trainer also fine-tunes Cellpose-DINO.
    case 'cellpose':
      return 'Cellpose';
    default:
      return null;
  }
}

/**
 * Whether a run of this model can start from this page: the service reports it,
 * and its trainer is one the page offers. `options` is the service's own list.
 */
export function isModelOffered(
  options: { modelType: string; backend: string }[],
  modelType: string | null | undefined,
): boolean {
  const backend = options.find((o) => o.modelType === modelType)?.backend;
  return !!backend && isListedBackend(backend);
}

/** The trainer an individual model's backend belongs to, or null. */
export function trainerForBackend(
  trainers: TrainerOption[],
  backend: string | undefined,
): TrainerOption | null {
  if (!backend) return null;
  return trainers.find((t) => t.backends.includes(backend)) ?? null;
}

/**
 * One site allowed to receive a training run.
 *
 * `clientPrefix` matches the client-id portion of a service id. The site's pods
 * are named `bioengine-worker-<site>-<replicaset>-<rand>`, and each deployed
 * app gets its own sub-client under that same prefix, so the prefix identifies
 * a site and only that site. This is the same mechanism the model-runner's site
 * toggle uses (`utils/bioengineService.ts`), kept deliberately identical.
 */
export interface TrainingSitePolicy {
  id: string;
  /** What the user reads. */
  name: string;
  /** Where it is, one short phrase, behind the info button. */
  about: string;
  clientPrefix: string;
  /** False keeps a site out of the picker even when it is serving training. */
  trains: boolean;
}

/**
 * The sites, with today's policy.
 *
 * All three accept runs, which is not the review's wording and is deliberate:
 * see this module's header for the measurement. The point of the flag is that
 * turning a site off is one word here, and the page then says, correctly, that
 * no site is accepting runs rather than offering one that would refuse.
 */
export const TRAINING_SITES: TrainingSitePolicy[] = [
  {
    id: 'berzelius',
    name: 'Berzelius',
    about: 'The NSC Berzelius GPU cluster in Linköping, Sweden.',
    clientPrefix: 'bioengine-worker-berzelius-',
    trains: true,
  },
  {
    id: 'kth',
    name: 'KTH',
    about: 'The KTH Royal Institute of Technology cluster in Stockholm, Sweden.',
    clientPrefix: 'bioengine-worker-kth-',
    trains: true,
  },
  {
    id: 'denbi',
    name: 'de.NBI',
    about: 'The de.NBI cloud in Germany, which also serves the model runner.',
    clientPrefix: 'bioengine-worker-denbi-',
    trains: true,
  },
];

/**
 * Which site a service id belongs to, or null for one this page does not name.
 *
 * Null is the allow-list doing its job: a worker in someone's own workspace, or
 * a site nobody has added here, is not offered as a place to send a run. The
 * developer override under "Advanced" is the deliberate way past it.
 */
export function siteOfServiceId(serviceId: string): TrainingSitePolicy | null {
  // `<workspace>/<client>:<service>`. Only the client part carries the site.
  const slash = serviceId.indexOf('/');
  const client = slash >= 0 ? serviceId.slice(slash + 1) : serviceId;
  const colon = client.indexOf(':');
  const clientId = colon >= 0 ? client.slice(0, colon) : client;
  return TRAINING_SITES.find((s) => clientId.startsWith(s.clientPrefix)) ?? null;
}
