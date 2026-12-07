/**
 * A finished run's configuration, in words rather than in wire keys.
 *
 * The runs page used to render the config map straight through, turning
 * underscores into spaces: "diam mean", "n epochs", "metrics loss". A
 * click-through named those three. `key.replace(/_/g, ' ')` is not a
 * translation, it is a typographic accident that happens to be readable for
 * `batch_size` and unreadable for everything the backend named tersely.
 *
 * The keys are not guessed. The trainer projects a run's parameters through an
 * explicit allow-list, `RUN_CONFIG_FIELDS`, of exactly twelve fields, so this
 * map covers all twelve by name. A thirteenth added server-side still renders,
 * under the old underscore-stripped fallback, rather than disappearing.
 */

/** The twelve fields the trainer will show a client, named for a reader. */
export const RUN_CONFIG_LABELS: Record<string, string> = {
  model_type: 'Base model',
  n_epochs: 'Epochs',
  batch_size: 'Batch size',
  learning_rate: 'Learning rate',
  diam_mean: 'Expected object diameter',
  val_fraction: 'Validation share, used only if none was given',
  n_samples: 'Samples per epoch',
  train_tile_size: 'Training tile',
  patch_shape: 'Training patch',
  metrics: 'Metrics',
  resume_session_id: 'Continued from run',
  pool_provenance: 'Model pool',
};

/** The label for a config key, falling back to the old reading for a new one. */
export function runConfigLabel(key: string): string {
  return RUN_CONFIG_LABELS[key] ?? key.replace(/_/g, ' ');
}

/**
 * One config value as text.
 *
 * `String(value)` was enough until a field arrived holding an object, at which
 * point the page printed "[object Object]" at the reader. `metrics` is the one
 * in the allow-list that can, so objects are flattened into their own
 * `key: value` pairs rather than stringified.
 */
export function formatRunConfigValue(value: unknown): string {
  if (Array.isArray(value)) return value.join(' x ');
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${runConfigLabel(k).toLowerCase()} ${String(v)}`)
      .join(', ');
  }
  return String(value);
}

/**
 * The note that explains a training patch smaller than the one requested.
 *
 * A click-through read "patch shape 152 x 512" on a run configured with 512 and
 * had nothing to tell it why. It is not a bug and it is not the page's
 * invention: the trainer clamps each axis to the smallest image in the split
 * before training, `ph = (min(patch_shape[0], min_h), min(patch_shape[1],
 * min_w))`, and stores the clamped pair as `patch_shape`. So the number shown
 * is the one that was USED, which is the right number to show, and what was
 * missing is the sentence saying it may not be the one that was asked for.
 *
 * Stated as a fact about the field rather than as a claim about this run,
 * because the config carries only the applied value: there is no requested
 * value beside it to compare against, and a page may not assert a clamp it
 * cannot see. Returns null when there is no patch to annotate.
 */
export function patchClampNote(config: Record<string, unknown> | null | undefined): string | null {
  if (!config || config.patch_shape === undefined || config.patch_shape === null) return null;
  return 'Each side is clamped to the smallest image in the split, so this can be smaller than the patch size that was requested.';
}
