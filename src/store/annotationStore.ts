import { create } from 'zustand';
import { normaliseHex } from '../components/colab/labelColours';
import { MICRO_SAM_MODEL_TYPE, MICRO_SAM_MODEL_OPTIONS } from '../utils/microSamService';

export type AnnotationTool = 'move' | 'select' | 'polygon' | 'cutter' | 'eraser' | 'expander' | 'sambox';

export interface Label {
  id: string;
  name: string;
  /** The colour shown: the user's own if there is one, else the default. */
  color: string;
  /** The dataset's colour, kept by the store while the user's own is shown. */
  defaultColor?: string;
  /**
   * The label's "what to annotate" note, shown on demand and never as
   * permanent prose. Empty when the label has none. Optional because the
   * hardcoded defaults below predate it.
   */
  guide?: string;
  /**
   * Where `guide` stands, which an empty string cannot say on its own.
   *
   * Three states, because collapsing any two of them makes the UI state
   * something untrue:
   *   'loaded'      the guide was read. Empty means nobody wrote one.
   *   'unavailable' the read did not succeed, so the guide is unknown.
   *   'loading'     nothing has been read yet.
   *
   * A boolean was tried first and was not enough: it merged 'loading' into
   * 'unavailable', so for the moment between first paint and discovery
   * answering, the panel told the user the guide could not be loaded while it
   * was still loading. A live run caught that.
   *
   * Absent is treated as 'loading', which is the safe reading for the
   * hardcoded defaults below.
   */
  guideState?: 'loading' | 'loaded' | 'unavailable';
}

/**
 * The colour written into a mask. It is saved with the dataset, so it is the
 * dataset's and never the one a person picked for their own screen.
 */
export const datasetColour = (label: { color: string; defaultColor?: string }): string =>
  label.defaultColor ?? label.color;

const DEFAULT_LABELS: Label[] = [
  { id: 'cell', name: 'Cell', color: '#0084ff' },
  { id: 'nucleus', name: 'Nucleus', color: '#fa3c4c' },
  { id: 'background', name: 'Background', color: '#44bec7' },
];

/**
 * Field-by-field, so `setLabels` can keep an existing object rather than
 * replace it with an identical one. Every field is compared: leaving one out
 * would make a real change invisible, which is worse than an extra render.
 */
const sameLabel = (a: Label | null, b: Label | null): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.name === b.name &&
    a.color === b.color &&
    a.defaultColor === b.defaultColor &&
    a.guide === b.guide &&
    a.guideState === b.guideState);

const sameLabelList = (a: Label[], b: Label[]): boolean =>
  a === b || (a.length === b.length && a.every((label, i) => sameLabel(label, b[i])));

/** Snapshot of vector source state for undo */
export interface UndoSnapshot {
  geojson: string;
}

/** The colours a person chose for one dataset's labels, kept in this browser. */
const ownColoursKey = (scope: string) => `bioimage-annotate-label-colours:${scope}`;

function readOwnColours(scope: string): Record<string, string> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(ownColoursKey(scope)) ?? '{}');
    return Object.fromEntries(
      Object.entries(stored ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string' && !!normaliseHex(e[1])),
    );
  } catch {
    return {};
  }
}

/** The same label object when the user has no colour of their own for it. */
const withOwnColour = (label: Label, own: Record<string, string>): Label => {
  const { defaultColor, ...rest } = label;
  const theirs = datasetColour(label);
  const mine = own[label.id];
  if (mine && mine !== theirs) return { ...rest, color: mine, defaultColor: theirs };
  return defaultColor === undefined ? label : { ...rest, color: theirs };
};

const MAX_UNDO = 10;

// Round 33: brush painting mode. 'lasso' is the existing freehand-outline
// behavior for the polygon/expander/eraser tools; 'brush' swaps it for a
// circular painting cursor performing the same new/add/remove mask ops.
export type DrawMode = 'lasso' | 'brush';

export const MIN_BRUSH_RADIUS = 5;
export const MAX_BRUSH_RADIUS = 150;
export const BRUSH_RADIUS_STEP = 5;
const DEFAULT_BRUSH_RADIUS = 20;

function clampBrushRadius(radius: number): number {
  return Math.min(MAX_BRUSH_RADIUS, Math.max(MIN_BRUSH_RADIUS, radius));
}

const DRAW_MODE_STORAGE_KEY = 'bioimage-annotation-draw-mode';
const BRUSH_RADIUS_STORAGE_KEY = 'bioimage-annotation-brush-radius';
const SAMBOX_MODEL_STORAGE_KEY = 'bioimage-annotation-sambox-model-type';

const SAMBOX_MODEL_TYPES = MICRO_SAM_MODEL_OPTIONS.map((o) => o.modelType);

function readStoredSamBoxModelType(): string {
  try {
    const raw = window.localStorage.getItem(SAMBOX_MODEL_STORAGE_KEY);
    if (raw && SAMBOX_MODEL_TYPES.includes(raw)) return raw;
    return MICRO_SAM_MODEL_TYPE;
  } catch {
    return MICRO_SAM_MODEL_TYPE;
  }
}

function persistSamBoxModelType(modelType: string) {
  try {
    window.localStorage.setItem(SAMBOX_MODEL_STORAGE_KEY, modelType);
  } catch {
    // localStorage unavailable (private mode); falls back to session-only.
  }
}

function readStoredDrawMode(): DrawMode {
  try {
    const raw = window.localStorage.getItem(DRAW_MODE_STORAGE_KEY);
    if (raw === 'lasso') return 'lasso';
    return 'brush';
  } catch {
    return 'brush';
  }
}

function persistDrawMode(mode: DrawMode) {
  try {
    window.localStorage.setItem(DRAW_MODE_STORAGE_KEY, mode);
  } catch {
    // localStorage unavailable (private mode); falls back to session-only.
  }
}

function readStoredBrushRadius(): number {
  try {
    const raw = window.localStorage.getItem(BRUSH_RADIUS_STORAGE_KEY);
    if (raw === null) return DEFAULT_BRUSH_RADIUS;
    const n = Number(raw);
    return Number.isFinite(n) ? clampBrushRadius(n) : DEFAULT_BRUSH_RADIUS;
  } catch {
    return DEFAULT_BRUSH_RADIUS;
  }
}

function persistBrushRadius(radius: number) {
  try {
    window.localStorage.setItem(BRUSH_RADIUS_STORAGE_KEY, String(radius));
  } catch {
    // localStorage unavailable (private mode); falls back to session-only.
  }
}

// Round 33: mask color is a single hue applied uniformly to every mask
// (existing + future), saturation/lightness held fixed. The default hue
// matches the previous default mask color (#0084ff) so nothing changes
// visually until a user opens the mask color dialog.
/** Fill opacity of masks until the user moves the slider: the old fixed '40' alpha, about 25%. */
export const DEFAULT_MASK_OPACITY = 0.25;
export const DEFAULT_MASK_HUE = 209;
export const MASK_COLOR_SATURATION = 100;
export const MASK_COLOR_LIGHTNESS = 50;

const MASK_HUE_STORAGE_KEY = 'bioimage-annotation-mask-hue';

function readStoredMaskHue(): number {
  try {
    const raw = window.localStorage.getItem(MASK_HUE_STORAGE_KEY);
    if (raw === null) return DEFAULT_MASK_HUE;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.min(360, Math.max(0, n)) : DEFAULT_MASK_HUE;
  } catch {
    return DEFAULT_MASK_HUE;
  }
}

function persistMaskHue(hue: number) {
  try {
    window.localStorage.setItem(MASK_HUE_STORAGE_KEY, String(hue));
  } catch {
    // localStorage unavailable (private mode); the in-memory value still
    // applies for the rest of this session, it just won't survive reload.
  }
}

/** HSL (hue in degrees, saturation/lightness in percent) -> `#rrggbb`. */
export function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const light = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (n: number) => Math.round(f(n) * 255).toString(16).padStart(2, '0');
  return `#${toHex(0)}${toHex(8)}${toHex(4)}`;
}

export interface AnnotationState {
  activeTool: AnnotationTool;
  setActiveTool: (tool: AnnotationTool) => void;

  labels: Label[];
  activeLabel: Label;
  setActiveLabel: (label: Label) => void;
  /**
   * Replace the label set with the dataset's own, and say which one this
   * session is annotating.
   *
   * `active` is null when the page was opened without a `?label=`, and then
   * the current active label is LEFT ALONE rather than reset to the first of
   * the new set. Picking one would stamp a name the user did not choose onto
   * everything they then draw, which is the defect this setter exists to end.
   */
  setLabels: (labels: Label[], active: Label | null) => void;
  /** The user's own colours, by label id, laid over the dataset's. */
  ownColours: Record<string, string>;
  /** Give a label a colour of the user's own, or with null the default again. */
  setOwnColour: (labelId: string, colour: string | null) => void;

  imageUrl: string | null;
  imageWidth: number;
  imageHeight: number;
  setImageInfo: (url: string, width: number, height: number) => void;

  segmentationPending: boolean;
  setSegmentationPending: (pending: boolean) => void;

  isLoading: boolean;
  setIsLoading: (loading: boolean) => void;

  error: string | null;
  setError: (error: string | null) => void;

  undoStack: UndoSnapshot[];
  pushUndo: (snapshot: UndoSnapshot) => void;
  popUndo: () => UndoSnapshot | undefined;
  canUndo: boolean;

  /** Persisted so it survives reload, since it changes the gesture of the
   *  adjacent draw/erase/expand tools and gets flipped often mid-annotation. */
  drawMode: DrawMode;
  setDrawMode: (mode: DrawMode) => void;

  /** Persisted alongside drawMode for the same reason. */
  brushRadius: number;
  setBrushRadius: (radius: number) => void;
  increaseBrushRadius: (step?: number) => void;
  decreaseBrushRadius: (step?: number) => void;

  /** Single hue (0-360) applied to every mask's fill/stroke. Persisted so it
   *  survives reload. */
  maskHue: number;
  setMaskHue: (hue: number) => void;
  resetMaskHue: () => void;

  /** Labels whose masks are hidden on the canvas (the eye toggle), by label id. */
  hiddenLabels: string[];
  toggleLabelHidden: (labelId: string) => void;
  /**
   * The dataset `hiddenLabels` and `ownColours` belong to. Label ids are names, so the same
   * id exists in many datasets, and hiding "cells" in one must not hide it in
   * the next one opened in the same tab.
   */
  hiddenLabelsScope: string | null;
  /** Point both at a dataset. Nothing is hidden in a dataset just opened. */
  scopeHiddenLabels: (scope: string) => void;
  /** Fill opacity of the masks, 0 to 1, one slider for every label. */
  maskOpacity: number;
  setMaskOpacity: (opacity: number) => void;

  /** Which of the 6 uSAM generalists the Interactive Segmentation (sambox)
   *  tool uses. Persisted since it's a deliberate, infrequent choice made via
   *  the model-selection dialog, not per-session state. Selecting a model
   *  here downloads nothing; the decoder and embedding are fetched lazily on
   *  first use. */
  samBoxModelType: string;
  setSamBoxModelType: (modelType: string) => void;
}

export const useAnnotationStore = create<AnnotationState>((set, get) => ({
  activeTool: 'move',
  setActiveTool: (tool) => set({ activeTool: tool }),

  labels: DEFAULT_LABELS,
  activeLabel: DEFAULT_LABELS[0],
  setActiveLabel: (label) => set({ activeLabel: label }),
  // Keeps the EXISTING objects when nothing about them changed.
  //
  // The page calls this twice for the same label: once synchronously from the
  // URL, then again when label discovery answers. A fresh object with
  // identical fields is still a new identity, and `activeLabel` is a hook
  // dependency on the page, so the second call used to invalidate a chain of
  // callbacks and re-fire an effect that picks and loads an image. On a whole
  // slide, which takes seconds to open, that abandoned the first load and
  // fetched a second random image. A review caught it.
  //
  // So an update that says the same thing is not an update.
  //
  // The labels come in with the dataset's colours. The user's own go over them.
  setLabels: (labels, active) =>
    set((state) => {
      const shown = (label: Label) => {
        // A label taken from the store and coloured again still holds an old default.
        const { defaultColor, ...rest } = label;
        return withOwnColour(defaultColor === undefined ? label : rest, state.ownColours);
      };
      const nextLabels = labels.length ? labels.map(shown) : state.labels;
      const nextActive = active ? shown(active) : state.activeLabel;
      return {
        labels: sameLabelList(state.labels, nextLabels) ? state.labels : nextLabels,
        activeLabel: sameLabel(state.activeLabel, nextActive) ? state.activeLabel : nextActive,
      };
    }),

  ownColours: {},
  setOwnColour: (labelId, colour) =>
    set((state) => {
      const { [labelId]: _previous, ...others } = state.ownColours;
      const hex = colour === null ? null : normaliseHex(colour);
      const label = state.labels.find((l) => l.id === labelId);
      const isDefault = hex === null || (!!label && hex === datasetColour(label));
      const ownColours = isDefault ? others : { ...others, [labelId]: hex };
      if (state.hiddenLabelsScope) {
        try {
          window.localStorage.setItem(ownColoursKey(state.hiddenLabelsScope), JSON.stringify(ownColours));
        } catch {
          // No storage (private mode): the colour lasts as long as the page.
        }
      }
      const shown = (l: Label) => (l.id === labelId ? withOwnColour(l, ownColours) : l);
      return { ownColours, labels: state.labels.map(shown), activeLabel: state.activeLabel && shown(state.activeLabel) };
    }),

  imageUrl: null,
  imageWidth: 0,
  imageHeight: 0,
  setImageInfo: (url, width, height) => set({ imageUrl: url, imageWidth: width, imageHeight: height }),

  segmentationPending: false,
  setSegmentationPending: (pending) => set({ segmentationPending: pending }),

  isLoading: false,
  setIsLoading: (loading) => set({ isLoading: loading }),

  error: null,
  setError: (error) => set({ error }),

  undoStack: [],
  canUndo: false,
  pushUndo: (snapshot) => set((state) => {
    const stack = [...state.undoStack, snapshot].slice(-MAX_UNDO);
    return { undoStack: stack, canUndo: stack.length > 0 };
  }),
  popUndo: () => {
    const state = get();
    if (state.undoStack.length === 0) return undefined;
    const stack = [...state.undoStack];
    const snapshot = stack.pop()!;
    set({ undoStack: stack, canUndo: stack.length > 0 });
    return snapshot;
  },

  drawMode: readStoredDrawMode(),
  setDrawMode: (mode) => {
    persistDrawMode(mode);
    set({ drawMode: mode });
  },

  brushRadius: readStoredBrushRadius(),
  setBrushRadius: (radius) => {
    const clamped = clampBrushRadius(radius);
    persistBrushRadius(clamped);
    set({ brushRadius: clamped });
  },
  // The runtime typeof guard (not just the default) matters: passing these
  // straight to onClick hands them a MouseEvent as `step`, and
  // radius + event = NaN, which clamp then propagates.
  increaseBrushRadius: (step = BRUSH_RADIUS_STEP) => set((state) => {
    const s = typeof step === 'number' && Number.isFinite(step) ? step : BRUSH_RADIUS_STEP;
    const clamped = clampBrushRadius(state.brushRadius + s);
    persistBrushRadius(clamped);
    return { brushRadius: clamped };
  }),
  decreaseBrushRadius: (step = BRUSH_RADIUS_STEP) => set((state) => {
    const s = typeof step === 'number' && Number.isFinite(step) ? step : BRUSH_RADIUS_STEP;
    const clamped = clampBrushRadius(state.brushRadius - s);
    persistBrushRadius(clamped);
    return { brushRadius: clamped };
  }),

  maskHue: readStoredMaskHue(),
  setMaskHue: (hue) => {
    const clamped = Math.min(360, Math.max(0, hue));
    persistMaskHue(clamped);
    set({ maskHue: clamped });
  },
  resetMaskHue: () => {
    persistMaskHue(DEFAULT_MASK_HUE);
    set({ maskHue: DEFAULT_MASK_HUE });
  },

  hiddenLabels: [],
  toggleLabelHidden: (labelId) =>
    set((state) => ({
      hiddenLabels: state.hiddenLabels.includes(labelId)
        ? state.hiddenLabels.filter((id) => id !== labelId)
        : [...state.hiddenLabels, labelId],
    })),
  hiddenLabelsScope: null,
  scopeHiddenLabels: (scope) =>
    set((state) => {
      if (state.hiddenLabelsScope === scope) return state;
      const ownColours = readOwnColours(scope);
      return {
        hiddenLabelsScope: scope,
        hiddenLabels: [],
        ownColours,
        labels: state.labels.map((l) => withOwnColour(l, ownColours)),
        activeLabel: state.activeLabel && withOwnColour(state.activeLabel, ownColours),
      };
    }),
  maskOpacity: DEFAULT_MASK_OPACITY,
  setMaskOpacity: (opacity) => set({ maskOpacity: Math.min(1, Math.max(0, opacity)) }),

  samBoxModelType: readStoredSamBoxModelType(),
  setSamBoxModelType: (modelType) => {
    persistSamBoxModelType(modelType);
    set({ samBoxModelType: modelType });
  },
}));
