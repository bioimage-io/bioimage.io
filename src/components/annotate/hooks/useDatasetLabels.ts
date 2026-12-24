import { useCallback, useEffect, useRef, useState } from 'react';
import { Label, useAnnotationStore } from '../../../store/annotationStore';
import { DatasetLabelRef, discoverLabelsWithStatus, toArtifactId } from '../../colab/datasetApi';
import { ColouredLabelRef } from '../../colab/labelColours';
import { toAnnotationLabels } from '../datasetLabels';
import { sameLabelColours, withDatasetColours } from '../pageLabelColours';

/** How long the page waits for the dataset's label order before it goes on without it. */
export const ORDER_TIMEOUT_MS = 60_000;
/** How long it waits for the label folders once the order is settled. */
export const FOLDERS_TIMEOUT_MS = 10_000;

export interface DatasetLabelsOptions {
  /** Whether the dataset's record can be asked for at all: the service is there and has not refused this visitor. */
  connected: boolean;
  /** The labels in the order the dataset stores them, or null while that is not known. */
  order: readonly ColouredLabelRef[] | null;
  /** The read of that order failed. It may still arrive later. */
  orderFailed: boolean;
  artifactManager: any;
  artifactId: string | undefined;
  /** The label the page was opened for, from the link. */
  sessionLabel: string | undefined;
}

export interface DatasetLabelsState {
  /**
   * The labels may still be sorted another way. Until this is false no label
   * may carry a number or be chosen, because the number could go to another
   * label a moment later and masks would be stored under the wrong one.
   */
  loading: boolean;
  /** The labels were released without the dataset's order, and may differ from it. */
  orderUnknown: boolean;
  /** Settles when the label folders have been read, or could not be. */
  waitForLabels: () => Promise<Label[] | void>;
}

/** `next` in the order of `shown`; labels that are new come after those. */
export function keepShownOrder<T extends { id: string }>(next: readonly T[], shown: readonly string[]): T[] {
  const byId = new Map(next.map((l) => [l.id, l]));
  return [
    ...shown.flatMap((id) => byId.get(id) ?? []),
    ...next.filter((l) => !shown.includes(l.id)),
  ];
}

/**
 * Put the DATASET's labels into the store, and make the session's one active.
 *
 * The label from the link is applied FIRST, synchronously: it is what the save
 * path keys its directory on, so it must be right from the first paint
 * whatever the network does. The label folders then bring the rest of the set
 * and the descriptions, and the dataset's record brings the order and with it
 * the colours. The two arrive in any order.
 *
 * Once both have settled the order is FIXED for as long as the page shows this
 * dataset. Whatever arrives later may recolour a label or add one at the end,
 * but never gives a label another number: somebody who learned that 2 is
 * "nucleus" goes on pressing 2.
 *
 * A failed read of the folders is not an error on screen: the annotator still
 * has the right label and can work.
 */
export function useDatasetLabels({
  connected, order, orderFailed, artifactManager, artifactId, sessionLabel: linkLabel,
}: DatasetLabelsOptions): DatasetLabelsState {
  // Trimmed as toAnnotationLabels does, or the label would not be found among its own.
  const sessionLabel = linkLabel?.trim();
  const setLabels = useAnnotationStore((s) => s.setLabels);
  const [loading, setLoading] = useState(true);
  const [orderUnknown, setOrderUnknown] = useState(false);
  // The folders were read, or could not be.
  const [foldersSettled, setFoldersSettled] = useState(false);

  const orderRef = useRef<readonly ColouredLabelRef[] | null>(null);
  const foldersRef = useRef<{ labels: DatasetLabelRef[]; listed: boolean } | null>(null);
  /** The label ids in the order that was fixed, or null before that. */
  const fixedRef = useRef<string[] | null>(null);
  /** Fixed without the dataset's order, or without a whole reading of its folders. */
  const guessedRef = useRef(false);
  /** Which dataset the refs are about, and the order of the one before it, still handed in until its own arrives. */
  const scopeRef = useRef(artifactId);
  const staleOrderRef = useRef<readonly ColouredLabelRef[] | null>(null);

  const readyRef = useRef<{ promise: Promise<Label[] | void>; resolve: (labels?: Label[]) => void } | null>(null);
  if (!readyRef.current) {
    let resolve: (labels?: Label[]) => void = () => {};
    const promise = new Promise<Label[] | void>((r) => { resolve = r; });
    readyRef.current = { promise, resolve };
  }
  const waitForLabels = useCallback(() => readyRef.current!.promise, []);

  /** Write what is known now into the store. `active` is an id, or null to keep the one in use. */
  const apply = useCallback((label: string, active: string | null): Label[] => {
    const folders = foldersRef.current;
    const sorted = withDatasetColours(
      toAnnotationLabels(folders?.labels, label).labels, orderRef.current, folders?.listed ?? false,
    );
    const next = fixedRef.current ? keepShownOrder(sorted, fixedRef.current) : sorted;
    if (fixedRef.current) {
      fixedRef.current = next.map((l) => l.id);
      if (guessedRef.current && orderRef.current && folders) {
        setOrderUnknown(sorted.some((l, i) => l.id !== next[i].id));
      }
    }
    const store = useAnnotationStore.getState();
    const wanted = active ?? store.activeLabel?.id;
    const chosen = next.find((l) => l.id === wanted) ?? null;
    // The descriptions count too, not only what sameLabelColours compares.
    const same = sameLabelColours(next, store.labels)
      && next.every((l, i) => l.guide === store.labels[i].guide && l.guideState === store.labels[i].guideState);
    if (!same || store.activeLabel?.id !== wanted) setLabels(next, chosen);
    return next;
  }, [setLabels]);

  // Another dataset: nothing known about the last one holds. Declared before
  // the effects below, so on the first run they start from the cleared state.
  useEffect(() => {
    if (scopeRef.current === artifactId) return;
    scopeRef.current = artifactId;
    staleOrderRef.current = order;
    orderRef.current = null;
    foldersRef.current = null;
    fixedRef.current = null;
    guessedRef.current = false;
    setLoading(true);
    setOrderUnknown(false);
    setFoldersSettled(false);
    // Only the change of dataset counts here, with the order handed in then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId]);

  // The label from the link, at once.
  useEffect(() => {
    if (sessionLabel) apply(sessionLabel, sessionLabel);
  }, [artifactId, sessionLabel, apply]);

  // The dataset's order, whenever it arrives or changes.
  useEffect(() => {
    if (!order || order === staleOrderRef.current) return;
    orderRef.current = order;
    if (sessionLabel) apply(sessionLabel, null);
    // A new link label is applied by the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, apply]);

  // The label folders. Read once: a reconnect gives a new artifact manager,
  // and that must not read the set again under the user's hands.
  useEffect(() => {
    if (!sessionLabel || !artifactManager || !artifactId || foldersRef.current?.listed) return;
    let active = true;
    (async () => {
      try {
        // The link carries the bare alias, and the artifact manager wants the
        // qualified id.
        const read = await discoverLabelsWithStatus(artifactManager, toArtifactId(artifactId));
        if (!active) return;
        // Complete only when the files were really read (`listed`). A refused
        // listing (a screening-link annotator on a private dataset) comes back
        // empty, and must not count as the whole set.
        foldersRef.current = read;
        readyRef.current?.resolve(apply(sessionLabel, null));
      } catch (err) {
        if (!active) return;
        // Silent to the user, never to a developer.
        console.warn('[AnnotatePage] label discovery failed, keeping the label from the URL', err);
        readyRef.current?.resolve();
      }
      setFoldersSettled(true);
    })();
    return () => { active = false; };
  }, [artifactManager, artifactId, sessionLabel, apply]);

  const fix = useCallback(() => {
    if (fixedRef.current) return;
    fixedRef.current = useAnnotationStore.getState().labels.map((l) => l.id);
    guessedRef.current = !orderRef.current || !foldersRef.current?.listed;
    setOrderUnknown(!orderRef.current);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!sessionLabel || !loading) return;
    const orderSettled = (!!order && order !== staleOrderRef.current) || orderFailed;
    if (orderSettled && foldersSettled) {
      fix();
      return;
    }
    // A request that never answers must not keep the labels away for good.
    if (!connected && !orderSettled) return;
    const timer = window.setTimeout(fix, orderSettled ? FOLDERS_TIMEOUT_MS : ORDER_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [sessionLabel, artifactId, loading, connected, order, orderFailed, foldersSettled, fix]);

  return { loading, orderUnknown, waitForLabels };
}
