import type { LabelExample } from './brokerApi';

/**
 * Examples are saved annotations the dataset owner marked as showing what a
 * label means. They are shown to annotators, and they are NOT progress: an
 * image whose only purpose is to be an example is not an image someone
 * annotated for the task. So a label's progress leaves the example images
 * out of both the count and the total.
 */

/** The identity of one saved pair, the same for a pointer and a listed pair. */
export function exampleKey(e: { userFolder?: string; user_folder?: string; stem: string; timestamp: string }): string {
  return `${e.userFolder ?? e.user_folder ?? ''}/${e.stem}/${e.timestamp}`;
}

/** Whether a listed pair is one of the examples. */
export function isExample(
  pair: { userFolder: string; stem: string; timestamp: string },
  examples: readonly LabelExample[] | undefined,
): boolean {
  if (!examples || examples.length === 0) return false;
  const key = exampleKey(pair);
  return examples.some((e) => exampleKey(e) === key);
}

/** The images the examples of one label are on. */
export function exampleStems(examples: readonly LabelExample[] | undefined): Set<string> {
  return new Set((examples ?? []).map((e) => e.stem));
}
