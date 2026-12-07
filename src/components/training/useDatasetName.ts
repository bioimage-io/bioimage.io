import { useEffect, useState } from 'react';
import { toArtifactId, withStageRetry } from '../colab/datasetApi';

/**
 * The dataset's manifest name, or null if it cannot be read.
 *
 * This is the same read the Colab lane adds to `colab/datasetApi.ts` on its
 * own branch. It is written here instead of waiting for that branch because
 * the two helpers it needs (`toArtifactId`, `withStageRetry`) are already
 * exported there, so owning 14 lines is cheaper than vendoring that file's
 * whole diff into this tree. When the Colab branch lands its own
 * `readDatasetName`, delete this and import theirs.
 */
async function readDatasetName(
  artifactManager: any,
  idOrAlias: string,
): Promise<string | null> {
  if (!artifactManager) return null;
  try {
    // The type parameter is not decoration. `withStageRetry` returns its
    // callback's type, which is `any` here, so under a current TypeScript
    // `artifact?.manifest` is an error on `{}` rather than the `any` the repo's
    // 3.9 infers. Naming the one field this function reads says what is
    // expected of the payload instead of leaning on `any`.
    const artifact = await withStageRetry<{ manifest?: { name?: unknown } }>(() =>
      artifactManager.read({ artifact_id: toArtifactId(idOrAlias), stage: true, _rkwargs: true }),
    );
    const name = artifact?.manifest?.name;
    return typeof name === 'string' && name.trim().length > 0 ? name : null;
  } catch {
    return null;
  }
}

/**
 * A dataset's display name for a page that only has its alias.
 *
 * Both training pages showed `annotation-mst3ebzz-o5px` where the dataset
 * page beside them showed "HPA Demo Dataset". On the fine-tuning page that
 * was not even dataset-dependent: it printed `dataset.name` from the broker's
 * `get_dataset`, and that payload carries no name at all, so the fallback to
 * the alias fired every time for everyone. The name lives in the artifact
 * manifest and nowhere else.
 *
 * Null while it is being read, and null for good if it cannot be read. Every
 * caller falls back to the alias, so a page never waits on this and never
 * fails because of it.
 */
export function useDatasetName(artifactManager: any, idOrAlias?: string): string | null {
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setName(null);
    if (!idOrAlias || !artifactManager) return undefined;
    readDatasetName(artifactManager, idOrAlias).then((found) => {
      if (active) setName(found);
    });
    return () => {
      active = false;
    };
  }, [artifactManager, idOrAlias]);

  return name;
}
