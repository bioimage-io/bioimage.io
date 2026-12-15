// WHICH of the two top-section buttons each page gets, and what the Applications page no longer
// carries.
//
// `ArtifactGrid` is rendered on four routes (`/models`, `/applications`, `/notebooks`,
// `/datasets`, see App.tsx). The owner asked for one identical top section on the first three,
// and did not name Notebooks, so Notebooks keeps the layout it has today and gets no button at
// all. This file is the only place that asserts that as a function of the PAGE rather than of a
// component in isolation.
//
// The rule changed on the owner's request: Applications now gets a BIOENGINE button instead of
// the copy-an-AI-prompt button, because the BioEngine is what runs applications, while that
// prompt names the `bioimageio-models` skill for finding and inspecting models. So the rule is
// now "exactly one of the two, and never both", and the cases below assert it in BOTH
// directions. Asserting only that each button appears where it should would pass just as happily
// against a gate that showed both buttons on every page.
//
// Each case checks the search box is there too, so "this button is not on this page" cannot be
// quietly true of a page that failed to render at all.
//
// The Applications case also still asserts the old Launch BioEngine PANEL is gone. That panel
// used to sit between the search row and the grid on that page only. The new button is not that
// panel coming back: it is a link in the hero, and the panel's own copy stays absent.
//
// Scope, so nothing here is overclaimed: this covers the page gate, the link's target and that
// removal. It does not exercise fetching, paging, filtering or layout, all of which are stubbed
// below. The layout is measured in a real browser instead, because jsdom does not lay out.
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { HashRouter, MemoryRouter } from 'react-router-dom';

const mockStore: any = {
  resources: [],
  resourceType: 'model',
  setResourceType: jest.fn(),
  fetchResources: jest.fn().mockResolvedValue(undefined),
  totalItems: 0,
  itemsPerPage: 12,
};

jest.mock('../store/hyphaStore', () => ({
  useHyphaStore: () => mockStore,
}));

jest.mock('../services/partnerService', () => ({
  partnerService: { fetchPartners: jest.fn().mockResolvedValue([]) },
}));

// The partner strip auto-rotates on a timer and fetches logos. Neither has anything to do with
// the gate, and leaving the timer running makes every case in this file leak one.
jest.mock('./PartnerScroll', () => () => <div data-testid="partner-scroll-stub" />);

// eslint-disable-next-line import/first
import { ArtifactGrid } from './ArtifactGrid';

const renderGrid = (type: 'model' | 'application' | 'notebook' | 'dataset') => {
  // The store's `resourceType` has to follow the prop, and this line is load bearing. The
  // BioEngine panel was gated on `resourceType === 'application'`, read from the STORE and not
  // from the prop, so with the store left at its default the "no BioEngine panel on
  // /applications" assertion below would have passed against the old code too. The mutation
  // control for this file is to restore the panel and watch that case go red; it only does
  // because of this line.
  mockStore.resourceType = type;
  return render(
    <MemoryRouter initialEntries={[`/${type}s`]}>
      <ArtifactGrid type={type} />
    </MemoryRouter>,
  );
};

// Renders under the app's REAL router. `renderGrid` uses MemoryRouter, under which a `Link`
// renders `href="/bioengine"`; the app mounts a HashRouter (App.tsx), so what a visitor actually
// clicks is `#/bioengine`. Asserting the target therefore has to use the same router the app
// does, or the test pins a string no visitor ever sees.
const renderGridHashRouted = (type: 'model' | 'application' | 'notebook' | 'dataset') => {
  mockStore.resourceType = type;
  window.location.hash = `#/${type}s`;
  return render(
    <HashRouter>
      <ArtifactGrid type={type} />
    </HashRouter>,
  );
};

const WITH_AGENT_BUTTON = ['model', 'dataset'] as const;
const WITH_BIOENGINE_BUTTON = ['application'] as const;
const ALL_TYPES = ['model', 'dataset', 'application', 'notebook'] as const;

describe('ArtifactGrid: where the AI instructions button appears', () => {
  it.each(WITH_AGENT_BUTTON)('renders it on the %s page', async (type) => {
    renderGrid(type);
    await waitFor(() => expect(
      screen.getByTestId('copy-agent-instructions'),
    ).toBeInTheDocument());
    // The page really rendered, so the presence above is about the gate and not about luck.
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('does NOT render it on the applications page, which has the BioEngine button instead', async () => {
    renderGrid('application');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect(screen.queryByTestId('copy-agent-instructions')).not.toBeInTheDocument();
  });

  it('does NOT render it on the notebooks page, which the owner did not name', async () => {
    renderGrid('notebook');
    // Wait for something the page always has, so the absence below is measured on a rendered
    // page rather than on one that has not got there yet.
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect(screen.queryByTestId('copy-agent-instructions')).not.toBeInTheDocument();
  });

  it('still renders the search box on every one of the four pages', async () => {
    // CONTROL. If the gate were written as an early return, or if the row collapsed when the
    // button is absent, the case above would pass for the wrong reason.
    for (const type of ALL_TYPES) {
      const view = renderGrid(type);
      await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
      view.unmount();
    }
  });
});

describe('ArtifactGrid: where the BioEngine button appears, and where it points', () => {
  it.each(WITH_BIOENGINE_BUTTON)('renders it on the %s page', async (type) => {
    renderGrid(type);
    await waitFor(() => expect(screen.getByTestId('open-bioengine')).toBeInTheDocument());
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it.each(['model', 'dataset', 'notebook'] as const)(
    'does NOT render it on the %s page',
    async (type) => {
      renderGrid(type);
      await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
      expect(screen.queryByTestId('open-bioengine')).not.toBeInTheDocument();
    },
  );

  it('points at the BioEngine page, as the address a visitor actually gets', async () => {
    // Under the app's HashRouter this is `#/bioengine`. Asserted as the rendered href rather
    // than by clicking it: a click would need the whole route tree mounted, and the thing that
    // can silently break is the target, not react-router's navigation.
    renderGridHashRouted('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine')).toBeInTheDocument());
    expect(screen.getByTestId('open-bioengine')).toHaveAttribute('href', '#/bioengine');
  });

  it('is a link, so it can be opened in a new tab', async () => {
    // A button with an onClick would look identical on screen and lose middle click, ctrl
    // click and copy-link-address. That is the reason it is an anchor, so it is asserted.
    renderGridHashRouted('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine')).toBeInTheDocument());
    expect(screen.getByTestId('open-bioengine').tagName).toBe('A');
  });

  it('carries a hover text saying what the BioEngine is for', async () => {
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine')).toBeInTheDocument());
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent(/run and deploy applications and models in the cloud/i);
    // The button names its own hover text, so a screen reader reaches the explanation too.
    expect(screen.getByTestId('open-bioengine')).toHaveAttribute('aria-describedby', tip.id);
  });
});

describe('ArtifactGrid: exactly one of the two buttons, never both and never neither', () => {
  // THE RULE, asserted as a rule rather than page by page. The cases above would catch a gate
  // that showed both buttons somewhere, so this is not the only thing standing between us and
  // that bug: it is the case that states the invariant in one place, so a page added to both
  // sets later fails here by construction instead of needing two new cases of its own.
  it.each(['model', 'dataset', 'application'] as const)(
    'the %s page has one button and only one',
    async (type) => {
      renderGrid(type);
      await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
      const present = [
        screen.queryByTestId('copy-agent-instructions'),
        screen.queryByTestId('open-bioengine'),
      ].filter(Boolean);
      expect(present).toHaveLength(1);
    },
  );

  it('the notebooks page has neither', async () => {
    renderGrid('notebook');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect(screen.queryByTestId('copy-agent-instructions')).not.toBeInTheDocument();
    expect(screen.queryByTestId('open-bioengine')).not.toBeInTheDocument();
  });
});

describe('ArtifactGrid: the BioEngine panel is gone from Applications', () => {
  it('does not render the Launch BioEngine block on the applications page', async () => {
    renderGrid('application');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());

    expect(screen.queryByText(/Launch BioEngine/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Run BioImage Models with BioEngine/i)).not.toBeInTheDocument();
    expect(screen.queryByAltText('BioEngine')).not.toBeInTheDocument();
  });

  it('CONTROL: the same queries find nothing on the other three pages either', async () => {
    // Without this, the case above would still pass if the panel had merely moved to another
    // page, or if the query itself had stopped matching anything anywhere.
    for (const type of ['model', 'dataset', 'notebook'] as const) {
      const view = renderGrid(type);
      await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
      expect(screen.queryByText(/Launch BioEngine/i)).not.toBeInTheDocument();
      view.unmount();
    }
  });
});

// THE WHEEL, and the reader who asked for less motion.
//
// The spin is CSS inside the SVG, so nothing here can observe it turning: jsdom does not animate
// and does not even parse the file. What IS the component's decision, and so what is worth
// guarding, is WHICH file it hands the `<img>`. That is the whole of the reduced-motion
// behaviour, because a `prefers-reduced-motion` query inside the SVG was measured NOT to work
// through an `<img>` and the swap is what replaced it.
//
// jsdom ships no `matchMedia` at all, so each case installs one and removes it again. Deleted
// rather than set back to undefined: the component tests for the property's presence, and a
// property that exists holding `undefined` is not the same as one that is absent, which is the
// state every other test in this file runs in.
describe('ArtifactGrid: the BioEngine wheel respects a reduced-motion preference', () => {
  const setMatchMedia = (matches: boolean) => {
    (window as any).matchMedia = (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? matches : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    });
  };

  afterEach(() => {
    delete (window as any).matchMedia;
  });

  it('turns, by serving the animated file, when no preference is set', async () => {
    setMatchMedia(false);
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine-wheel')).toBeInTheDocument());

    const wheel = screen.getByTestId('open-bioengine-wheel');
    expect(wheel).toHaveAttribute('src', '/static/img/bioengine-icon-spin.svg');
    expect(wheel).toHaveAttribute('data-spinning', 'true');
  });

  it('stands still, by serving the static file, when the reader asked for less motion', async () => {
    setMatchMedia(true);
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine-wheel')).toBeInTheDocument());

    await waitFor(() =>
      expect(screen.getByTestId('open-bioengine-wheel')).toHaveAttribute(
        'src',
        '/static/img/bioengine-icon-still.svg',
      ),
    );
    expect(screen.getByTestId('open-bioengine-wheel')).toHaveAttribute('data-spinning', 'false');
  });

  it('serves the static file in the FIRST committed render, not after an effect corrects it', async () => {
    // WHY THIS CASE EXISTS. The two cases above use `waitFor`, so they pass whether the
    // preference is read during render or set afterwards by the effect: a reviewer measured that
    // reverting `useState(readPrefersReducedMotion)` to `useState(false)` left all 24 cases
    // green. The difference it hides is one commit of a spinning wheel shown to a reader who
    // asked for less motion, which is the whole point of the feature.
    //
    // HOW IT SEES THE FIRST COMMIT. React runs every layout effect for a commit before any
    // passive effect, and the component syncs the preference in a `useEffect`, which is passive.
    // So a layout effect in a WRAPPER reads the DOM exactly as it was first painted, before the
    // sync can change it. Reading it after `render()` returns cannot work: by then the passive
    // effect has run and both implementations agree.
    setMatchMedia(true);
    const atFirstCommit: (string | null)[] = [];
    const Probe: React.FC<{ children: React.ReactNode }> = ({ children }) => {
      React.useLayoutEffect(() => {
        const wheel = document.querySelector('[data-testid="open-bioengine-wheel"]');
        atFirstCommit.push(wheel ? wheel.getAttribute('data-spinning') : null);
      }, []);
      return <>{children}</>;
    };
    mockStore.resourceType = 'application';
    render(
      <MemoryRouter initialEntries={['/applications']}>
        <Probe>
          <ArtifactGrid type="application" />
        </Probe>
      </MemoryRouter>,
    );

    // The probe ran, and the wheel existed when it did, or this would assert nothing.
    expect(atFirstCommit).toHaveLength(1);
    expect(atFirstCommit[0]).not.toBeNull();
    expect(atFirstCommit[0]).toBe('false');
  });

  it('CONTROL: with no preference, the first committed render is the turning one', async () => {
    // Without this, the case above would also pass on a component that never spins at all.
    setMatchMedia(false);
    const atFirstCommit: (string | null)[] = [];
    const Probe: React.FC<{ children: React.ReactNode }> = ({ children }) => {
      React.useLayoutEffect(() => {
        const wheel = document.querySelector('[data-testid="open-bioengine-wheel"]');
        atFirstCommit.push(wheel ? wheel.getAttribute('data-spinning') : null);
      }, []);
      return <>{children}</>;
    };
    mockStore.resourceType = 'application';
    render(
      <MemoryRouter initialEntries={['/applications']}>
        <Probe>
          <ArtifactGrid type="application" />
        </Probe>
      </MemoryRouter>,
    );

    expect(atFirstCommit).toEqual(['true']);
  });

  it('is decorative either way, so a screen reader is not told about it twice', async () => {
    setMatchMedia(false);
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine-wheel')).toBeInTheDocument());

    const wheel = screen.getByTestId('open-bioengine-wheel');
    expect(wheel).toHaveAttribute('alt', '');
    expect(wheel).toHaveAttribute('aria-hidden', 'true');
  });
});

// WHERE THE BUTTON'S FREE SPACE STARTS.
//
// The owner asked for the button centred between the FIRST CARD's left edge and the search box,
// and the card is not flush with the row the button sits in: the card grid gives its leftover
// width to the first item as an auto margin that changes with the viewport, measured between 0
// and 29px. So the left edge of the band is read from the card's own box at runtime, and these
// cases guard that it is read rather than assumed.
//
// jsdom reports every box as 0x0, so the boxes are fed by replacing `getBoundingClientRect` on
// the prototype for the duration of the case. Each stub counts the elements it answered for, and
// the cases assert those counts, so a DOM change that stops the component finding the card fails
// here instead of silently falling back to the starting value.
describe('ArtifactGrid: the BioEngine button starts at the first card, not at the row edge', () => {
  const original = Element.prototype.getBoundingClientRect;

  // `rowLeft` is where the search row begins, `cardLeft` where the first card's border is. The
  // band's own left should come out as the difference, because it is positioned inside the row.
  const feedBoxes = (rowLeft: number, cardLeft: number) => {
    const seen = { rows: 0, cards: 0 };
    (Element.prototype as any).getBoundingClientRect = function (this: Element) {
      const el = this as HTMLElement;
      const isRow = el.tagName === 'DIV' && el.classList.contains('relative') && el.classList.contains('mb-4');
      // Keyed off the component's OWN marker on the first column, not off MUI's `.MuiGrid-item`.
      // Keying it off the dependency's class name made these cases agree with the component for
      // the wrong reason: both looked up the same borrowed name, so neither would notice an MUI
      // upgrade renaming it.
      const isCard = el.parentElement?.getAttribute('data-testid') === 'first-card-item';
      if (isRow) seen.rows += 1;
      if (isCard) seen.cards += 1;
      const left = isRow ? rowLeft : isCard ? cardLeft : 0;
      return { x: left, left, top: 0, right: left + 300, bottom: 400, width: 300, height: 400, toJSON: () => ({}) } as DOMRect;
    };
    return seen;
  };

  afterEach(() => {
    Element.prototype.getBoundingClientRect = original;
  });

  it('puts the band where the card is, not where the row is', async () => {
    const seen = feedBoxes(100, 180);
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toBeInTheDocument());

    // Both boxes were actually consulted: the measurement happened, it was not skipped.
    expect(seen.rows).toBeGreaterThan(0);
    expect(seen.cards).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toHaveStyle({ left: '80px' }));
  });

  it('follows the card when the grid gives it a different margin', async () => {
    const seen = feedBoxes(16, 61);
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toBeInTheDocument());

    expect(seen.cards).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toHaveStyle({ left: '45px' }));
  });

  it('keeps its starting value when there is no card to measure', async () => {
    // No stub here, so every box is jsdom's 0x0 and the difference is 0. The button must not be
    // slammed against the row's own edge by a measurement that did not happen.
    renderGrid('application');
    await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toBeInTheDocument());

    expect(screen.getByTestId('open-bioengine-band')).toHaveStyle({ left: '32px' });
  });

  it('finds the first card WITHOUT asking the DOM for an MUI class name', async () => {
    // The measurement used to start at `grid.querySelector('.MuiGrid-item')`. A borrowed class
    // name is a dependency's private API: if MUI renames or drops it, the lookup returns null,
    // the measurement is skipped, and the button sits at 32px again with nothing red. The cases
    // above could not catch that, because they fed the box by looking up the same class.
    //
    // So this watches the DOM call the old code would have to make, and asserts in the same
    // render that the measurement still happened. One without the other proves nothing: a
    // component that measures nothing also never calls querySelector.
    //
    // IT WATCHES ONE SPELLING ONLY, which a reviewer measured: swapping the old lookup to
    // `grid.getElementsByClassName('MuiGrid-item')[0]` leaves all cases green, because only
    // Element.prototype.querySelector is wrapped here. querySelectorAll, closest and matches
    // go unseen too. The case below closes that by removing the class from the tree instead
    // of watching for it, which no spelling can get around. This one is kept because it names
    // the exact call that was there, so a straight revert reads clearly in the failure output.
    const realQS = Element.prototype.querySelector;
    const selectors: string[] = [];
    (Element.prototype as any).querySelector = function (this: Element, sel: string) {
      selectors.push(sel);
      return realQS.call(this, sel);
    };
    try {
      const seen = feedBoxes(16, 61);
      renderGrid('application');
      await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toHaveStyle({ left: '45px' }));

      expect(seen.cards).toBeGreaterThan(0);
      expect(selectors.filter(s => /Mui/.test(s))).toEqual([]);
    } finally {
      Element.prototype.querySelector = realQS;
    }
  });

  it('measures the first card with every MUI class name REMOVED from the tree', async () => {
    // The upgrade this row is about, made real instead of watched for. Every class token MUI
    // puts on an element is dropped on its way into the DOM, so the tree genuinely does not
    // carry `MuiGrid-item` or any other `Mui*` name. A lookup by class name then returns
    // nothing whichever API it uses: querySelector, querySelectorAll, getElementsByClassName,
    // closest, matches. The ref does not care, so the measurement still has to land.
    //
    // React assigns classes through the `className` property, and through setAttribute on a
    // few paths, so both are intercepted.
    const classDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'className');
    const realSetAttribute = Element.prototype.setAttribute;
    const dropped: string[] = [];
    const strip = (value: string) =>
      String(value)
        .split(/\s+/)
        .filter(token => {
          // Any token CARRYING the name, not only one starting with it: MUI ships both the
          // plain `MuiGrid-item` and emotion's `css-1idll1y-MuiGrid-root`, and a first pass
          // that anchored at the start left three of the latter in the tree.
          if (!/Mui/.test(token)) return true;
          dropped.push(token);
          return false;
        })
        .join(' ');

    if (classDesc?.set && classDesc.get) {
      Object.defineProperty(Element.prototype, 'className', {
        configurable: true,
        enumerable: classDesc.enumerable,
        get(this: Element) { return classDesc.get!.call(this); },
        set(this: Element, value: string) { classDesc.set!.call(this, strip(value)); },
      });
    }
    (Element.prototype as any).setAttribute = function (this: Element, name: string, value: string) {
      return realSetAttribute.call(this, name, name === 'class' ? strip(value) : value);
    };

    try {
      const seen = feedBoxes(16, 61);
      renderGrid('application');
      await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('open-bioengine-band')).toHaveStyle({ left: '45px' }));

      // The measurement happened on a real card box...
      expect(seen.cards).toBeGreaterThan(0);
      // ...and the removal was not a no-op. Without these two the case would also pass against
      // a tree that still carries the class, or one that renders nothing at all.
      expect(dropped.length).toBeGreaterThan(0);
      expect(document.querySelectorAll('[class*="Mui"]')).toHaveLength(0);
    } finally {
      if (classDesc) Object.defineProperty(Element.prototype, 'className', classDesc);
      Element.prototype.setAttribute = realSetAttribute;
    }
  });
});

describe('ArtifactGrid: the BioEngine button is white with the colour in its label', () => {
  // The owner turned down a gradient-FILLED button twice, so what it looks like is part of the
  // requirement and not only a style choice. These assert the two halves of the decision: the
  // chrome is the quiet treatment the search box and its sibling button use, and the BioEngine
  // page's gradient is on the TEXT. A revert to a filled button fails here rather than silently.
  it('wears the sibling button\'s white background and grey outline, not a gradient fill', async () => {
    renderGrid('application');
    const link = await screen.findByTestId('open-bioengine');

    expect(link.className).toContain('bg-white/80');
    expect(link.className).toContain('border-gray-200/70');
    // No gradient and no filled colour on the control itself.
    expect(link.className).not.toMatch(/bg-gradient/);
    expect(link.className).not.toMatch(/\bbg-(blue|purple|cyan|indigo)-\d{3}\b/);
    expect(link.className).not.toMatch(/\btext-white\b/);
  });

  it('paints the word BioEngine with the BioEngine page gradient, clipped to the text', async () => {
    renderGrid('application');
    const link = await screen.findByTestId('open-bioengine');
    const label = within(link).getByText('BioEngine');

    expect(label.className).toContain('bg-clip-text');
    expect(label.className).toContain('text-transparent');
    // The page header's exact stops, which is what the owner asked to reuse.
    expect(label.className).toContain('from-blue-600');
    expect(label.className).toContain('via-purple-600');
    expect(label.className).toContain('to-cyan-600');
    // Large enough that the gradient's weakest point clears the WCAG large-text bar.
    expect(label.className).toContain('text-xl');
    expect(label.className).toContain('font-bold');
  });
});
