import React from 'react';
import { act, render } from '@testing-library/react';
import type Map from 'ol/Map';
import AnnotationViewer from './AnnotationViewer';
import { AnnotationTool, useAnnotationStore } from '../../store/annotationStore';

/**
 * Every image gets a map of its own. The active tool has to be on the new one
 * too, also when the next image has the same size, as it has in most datasets.
 */

const SIZE = 400;
let getMap: () => Map | null = () => null;
const viewer = (url: string) => (
  <AnnotationViewer imageUrl={url} imageWidth={SIZE} imageHeight={SIZE} onMapReady={(fn) => { getMap = fn; }} />
);

/** What a tool puts on a map: interactions, the brush's cursor, and listeners. */
const attached = (map: Map) => ({
  interactions: map.getInteractions().getArray().map((i) => i.constructor.name).sort(),
  layers: map.getLayers().getLength(),
  listeners: ['singleclick', 'pointermove', 'pointerdrag', 'pointerdown']
    .map((type) => map.getListeners(type)?.length ?? 0),
});

beforeEach(() => {
  (global as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  useAnnotationStore.setState({ imageWidth: SIZE, imageHeight: SIZE });
});

const cases: Array<[AnnotationTool, 'lasso' | 'brush']> = [
  ['select', 'brush'], ['polygon', 'brush'], ['polygon', 'lasso'], ['cutter', 'brush'], ['eraser', 'brush'], ['expander', 'brush'],
];

it.each(cases)('has the tool %s (%s) on the next image of the same size', (tool, mode) => {
  act(() => useAnnotationStore.setState({ activeTool: 'move', drawMode: mode }));
  const { rerender } = render(viewer('blob:one'));
  const without = attached(getMap()!);
  act(() => useAnnotationStore.setState({ activeTool: tool }));
  const first = getMap()!;
  const onFirst = attached(first);
  expect(onFirst).not.toEqual(without);

  rerender(viewer('blob:two'));
  expect(getMap()).not.toBe(first);
  expect(attached(getMap()!)).toEqual(onFirst);
  expect(attached(first)).toEqual(without);
});

it('gives no canvas any more once it is gone', () => {
  let canvas: () => unknown = () => null;
  const { unmount } = render(
    <AnnotationViewer imageUrl="blob:one" imageWidth={SIZE} imageHeight={SIZE} onVectorSourceReady={(fn) => { canvas = fn; }} />,
  );
  expect(canvas()).not.toBeNull();
  unmount();
  expect(canvas()).toBeNull();
});
