import { create } from 'zustand';

/** The four boxes of the annotate page. */
export type PanelBoxId = 'tools' | 'labels' | 'actions' | 'info';

const KEYS: Record<PanelBoxId, string> = {
  tools: 'bioimage-toolbar-expanded',
  labels: 'bioimage-labels-expanded',
  actions: 'bioimage-actionpanel-expanded',
  info: 'bioimage-imageinfo-expanded',
};
const BOXES = Object.keys(KEYS) as PanelBoxId[];
const HELP_TEXTS_KEY = 'bioimage-annotate-help-texts';

function readStored(key: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    if (stored !== null) return stored !== 'false';
  } catch {}
  return fallback;
}
function store(key: string, value: boolean) {
  try { localStorage.setItem(key, String(value)); } catch {}
}

const roomy = typeof window !== 'undefined' && window.innerWidth >= 900;

interface PanelExpansionState {
  open: Record<PanelBoxId, boolean>;
  /**
   * Open or close one box. `exclusive` closes the others when it opens, for a
   * page too small to hold several open boxes and the image.
   */
  setOpen: (box: PanelBoxId, open: boolean, exclusive: boolean) => void;
  closeAll: () => void;
  /** As the user last left them, once there is room again. */
  reopenStored: () => void;
  /** Whether the boxes show their help texts, or only icon, name and key. */
  helpTexts: boolean;
  toggleHelpTexts: () => void;
}

const storedOpen = () =>
  Object.fromEntries(BOXES.map((box) => [box, readStored(KEYS[box], roomy)])) as Record<PanelBoxId, boolean>;

export const usePanelExpansion = create<PanelExpansionState>((set) => ({
  open: storedOpen(),
  setOpen: (box, open, exclusive) => {
    store(KEYS[box], open);
    set((state) => ({
      open: exclusive && open
        ? { tools: false, labels: false, actions: false, info: false, [box]: true }
        : { ...state.open, [box]: open },
    }));
  },
  // Not stored: this is the page's size talking, not the user.
  closeAll: () => set({ open: { tools: false, labels: false, actions: false, info: false } }),
  reopenStored: () => set({ open: storedOpen() }),
  helpTexts: readStored(HELP_TEXTS_KEY, true),
  toggleHelpTexts: () => set((state) => {
    store(HELP_TEXTS_KEY, !state.helpTexts);
    return { helpTexts: !state.helpTexts };
  }),
}));
