import React, { useEffect, useLayoutEffect, useState, useCallback, useRef, useMemo } from 'react';
import { toggleTag } from '../utils/modelSearch';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useHyphaStore } from '../store/hyphaStore';
import { partnerService } from '../services/partnerService';
import SearchBar from './SearchBar';
import ArtifactCard from './ArtifactCard';
import ArtifactCardSkeleton from './ArtifactCardSkeleton';
import PartnerScroll from './PartnerScroll';
import CopyAgentInstructions from './CopyAgentInstructions';
import OpenBioEngineButton from './OpenBioEngineButton';
import { Grid, LinearProgress } from '@mui/material';
import { keyframes } from '@emotion/react';
import TagSelection from './TagSelection';

// Gentle entrance for cards as a page of results arrives. Staggered per card
// (capped) so the grid cascades in rather than popping all at once.
const fadeInUp = keyframes`
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
`;

interface ResourceGridProps {
  type?: 'model' | 'application' | 'notebook' | 'dataset';
}

// The pages that offer the copy-an-AI-prompt button. Notebooks is deliberately absent: the
// owner asked for an identical top section on Models, Datasets and Applications and did not
// name Notebooks, so it keeps the layout it has today.
//
// Applications was removed from this set on the owner's request. An agent sent to browse
// applications wants the BioEngine, which is what RUNS them, not the `bioimageio-models` skill
// that this button's prompt names. So that page gets `OpenBioEngineButton` INSTEAD, and the two
// are alternatives rather than both appearing: see PAGES_WITH_BIOENGINE_BUTTON below. The test
// file asserts each page has exactly one of them, which is the part a later edit could break
// without either button disappearing.
const PAGES_WITH_AGENT_BUTTON: ReadonlySet<NonNullable<ResourceGridProps['type']>> =
  new Set<NonNullable<ResourceGridProps['type']>>(['model', 'dataset']);

// The pages that offer the BioEngine button. Exactly the pages the agent button does not cover
// among the three the owner named, so Notebooks gets neither and keeps its own layout.
const PAGES_WITH_BIOENGINE_BUTTON: ReadonlySet<NonNullable<ResourceGridProps['type']>> =
  new Set<NonNullable<ResourceGridProps['type']>>(['application']);

// Partners whose models live under the central `bioimageio/` workspace
// instead of their own workspace. Resource links for these partners take
// the form `bioimageio/<partner>` rather than `<partner>/<partner>`.
//
// TODO: drive this from the partner manifest itself rather than a
// hard-coded list (tracked separately) so newly added central-hosted
// partners don't need a code change here.
const CENTRAL_HOSTED_PARTNERS = ['stardist', 'qupath'];

// Build the link string a model declares to claim compatibility with the
// given partner. Used both for the click handler and for restoring the
// filter from a `?partner=...` URL param on first mount.
const partnerLinkFromId = (partnerId: string, workspace?: string): string => {
  const id = partnerId.toLowerCase();
  // Prefer the workspace the partner manifest declares. It is absent for all 13
  // partners today, so the hardcoded list below still carries stardist and
  // qupath; the moment the manifest gains the key, that list stops being
  // consulted for whichever partners set it. Default is the partner id, which is a
  // deliberate choice rather than a fallback.
  const ws = (workspace || '').trim().toLowerCase()
    || (CENTRAL_HOSTED_PARTNERS.includes(id) ? 'bioimageio' : id);
  return `${ws}/${id}`;
};

// Search-bar placeholder per resource type. The grid is rendered on
// type-scoped routes (`/models`, `/datasets`, ...) so the hint should
// reflect what is actually searchable on the current page rather than
// promising every type.
const SEARCH_PLACEHOLDER: Record<NonNullable<ResourceGridProps['type']>, string> = {
  model: 'Search models...',
  dataset: 'Search datasets...',
  application: 'Search applications...',
  notebook: 'Search notebooks...',
};

// What this page is showing, for messages that name it. The partner chip said "models" on
// every page, so a hand-typed /#/datasets?partner=... announced "Showing models from ..." over
// a grid of datasets.
const RESOURCE_PLURAL: Record<NonNullable<ResourceGridProps['type']>, string> = {
  model: 'models',
  dataset: 'datasets',
  application: 'applications',
  notebook: 'notebooks',
};

interface PaginationProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  onPageChange: (page: number) => void;
}

export const Pagination = ({ currentPage, totalPages, totalItems, onPageChange }: PaginationProps) => {
  const getPageNumbers = () => {
    const delta = 2; // Number of pages to show around current page
    const range = [];
    const rangeWithDots = [];

    // Always include first page
    range.push(1);

    // Add pages around current page
    for (let i = Math.max(2, currentPage - delta); i <= Math.min(totalPages - 1, currentPage + delta); i++) {
      range.push(i);
    }

    // Always include last page (if more than 1 page)
    if (totalPages > 1) {
      range.push(totalPages);
    }

    // Remove duplicates and sort
    const uniqueRange = Array.from(new Set(range)).sort((a, b) => a - b);

    // Add ellipsis where there are gaps
    let prev = 0;
    for (const page of uniqueRange) {
      if (page - prev > 1) {
        rangeWithDots.push('...');
      }
      rangeWithDots.push(page);
      prev = page;
    }

    return rangeWithDots;
  };

  const pageNumbers = getPageNumbers();

  return (
    <div className="flex justify-center items-center gap-2 mt-6 flex-wrap">
      <button
        onClick={() => onPageChange(currentPage - 1)}
        disabled={currentPage === 1}
        className="px-3 py-2 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        Previous
      </button>

      {/* Page numbers with ellipsis */}
      {pageNumbers.map((pageNum, index) => {
        if (pageNum === '...') {
          return (
            <span key={`ellipsis-${index}`} className="px-2 py-2 text-gray-500">
              ...
            </span>
          );
        }

        return (
          <button
            key={pageNum}
            onClick={() => onPageChange(pageNum as number)}
            className={`px-3 py-2 rounded-lg border transition-colors ${
              currentPage === pageNum
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
            }`}
          >
            {pageNum}
          </button>
        );
      })}

      <button
        onClick={() => onPageChange(currentPage + 1)}
        disabled={currentPage === totalPages}
        className="px-3 py-2 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        Next
      </button>

      {/* Page info */}
      <div className="ml-4 text-sm text-gray-600 hidden sm:block">
        Page {currentPage} of {totalPages} ({totalItems} items)
      </div>
    </div>
  );
};

export const ArtifactGrid: React.FC<ResourceGridProps> = ({ type }) => {
  const [loading, setLoading] = useState(true);
  const [searchParams, setSearchParams] = useSearchParams();

  // Derive page from URL search params (main's approach)
  const currentPage = parseInt(searchParams.get('page') || '1', 10) || 1;

  const location = useLocation();
  const {
    resources,
    resourceType,
    setResourceType,
    fetchResources,
    totalItems,
    itemsPerPage
  } = useHyphaStore();

  // Page is set via URL params directly
  const setCurrentPage = useCallback((page: number) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (page <= 1) {
        next.delete('page');
      } else {
        next.set('page', String(page));
      }
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // Initialize search query, tags, and partner filter from URL search
  // params so back-navigation and shared links restore the same view.
  // The search BOX is local state, because it must be allowed to run ahead of the address
  // while someone is typing. The FILTERS are not: they are read from the address on every
  // render, so the address is the single source of truth.
  //
  // They used to be mirrored into state by `useState` initialisers and written back by an
  // effect. That is two sources of truth, and the order of two effects decided which won: a
  // filter link opened while the page was already showing was ignored, and the address was
  // then rewritten to the stale filters. Two attempts to reconcile the two copies with a
  // comparison and then with an origin flag both made it worse, one inventing filter
  // combinations nobody asked for and the other freezing on the first filter for ever.
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') || '');
  const serverSearchQuery = searchParams.get('q') || '';
  const partnerId = searchParams.get('partner') || '';
  // The partner's own manifest entry, for its declared workspace and tags.
  // Looked up rather than passed from the click handler, because the filter is
  // also restored from a `?partner=` URL where no click happened.
  const [partnerEntry, setPartnerEntry] = useState<{ name?: string; workspace?: string; tags?: string[] } | null>(null);
  useEffect(() => {
    if (!partnerId) { setPartnerEntry(null); return; }
    let cancelled = false;
    partnerService.fetchPartners()
      .then(list => {
        if (cancelled) return;
        const hit = list.find(p => String(p.id).toLowerCase() === partnerId.toLowerCase());
        setPartnerEntry(hit ? { name: (hit as any).name, workspace: hit.workspace, tags: hit.tags } : null);
      })
      .catch(() => { /* partners unreachable: fall back to id-derived values */ });
    return () => { cancelled = true; };
  }, [partnerId]);
  const tagsParam = searchParams.get('tags') || '';
  const selectedTags = useMemo(
    () => (tagsParam ? tagsParam.split(',').filter(Boolean) : []),
    [tagsParam],
  );
  const [isTyping, setIsTyping] = useState(false);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const isInitialMount = useRef(true);

  // The ONE place filters are written. Everything that changes a filter goes through here, so
  // there is no second copy to drift and no effect writing the address behind anyone's back.
  const applyFilters = useCallback((next: { q?: string; tags?: string[]; partner?: string }) => {
    setSearchParams(prev => {
      const p = new URLSearchParams(prev);
      if (next.q !== undefined) { if (next.q) p.set('q', next.q); else p.delete('q'); }
      if (next.tags !== undefined) {
        if (next.tags.length) p.set('tags', next.tags.join(',')); else p.delete('tags');
      }
      if (next.partner !== undefined) {
        if (next.partner) p.set('partner', next.partner); else p.delete('partner');
      }
      // Back to page 1, in THIS write rather than a second one.
      //
      // Calling setCurrentPage(1) alongside this was the bug: it is also a setSearchParams
      // call, and the updater is handed the CURRENT params, not the pending ones, so the
      // second call started from params that did not have the new filter and overwrote it.
      // Measured with a probe: the debounce fired, applyFilters ran, its updater ran with
      // prev='', and the address still never changed.
      p.delete('page');
      return p;
    }, { replace: true });
  }, [setSearchParams]);

  // Keep the box in step with the address when the address changes under it, which is Back,
  // Forward, and a pasted link. Skipped while typing so it never fights the person at the
  // keyboard, which is the one case where the box is allowed to lead.
  // Depends on the ADDRESS only. It must not depend on `isTyping`: the debounce clears that
  // flag in the same tick as it writes the query, so this effect ran while the address was
  // still the old one and wiped the box mid-flight, which left typing filtering nothing at all.
  // Keyed on the address alone it is a no-op for typing, because by the time the address
  // carries the typed query the box already holds it.
  useEffect(() => {
    setSearchQuery(serverSearchQuery);
  }, [serverSearchQuery]);

  const getCurrentType = useCallback(() => {
    const path = location.pathname.split('/')[1];
    const typeMap: { [key: string]: string } = {
      'models': 'model',
      'datasets': 'dataset',
      'applications': 'application',
      'notebooks': 'notebook'
    };
    return typeMap[path] || null;
  }, [location.pathname]);

  useEffect(() => {
    const currentType = getCurrentType();
    setResourceType(currentType);
  }, [getCurrentType, setResourceType]);

  useEffect(() => {
    const loadResources = async () => {
      try {
        if (abortController) {
          abortController.abort();
        }

        const newAbortController = new AbortController();
        setAbortController(newAbortController);

        setLoading(true);
        await fetchResources(currentPage, serverSearchQuery, {
          tags: selectedTags,
          partnerLink: partnerId ? partnerLinkFromId(partnerId, partnerEntry?.workspace) : undefined,
          // The partner's declared tags, not its id. biapy declares ["BiaPy"],
          // so assuming id == tag only works by coincidence of case-folding.
          partnerId: partnerId || undefined,
          partnerTags: partnerEntry?.tags
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        console.error('Error loading resources:', error);
      } finally {
        setLoading(false);
        setAbortController(null);
      }
    };

    loadResources();
  }, [location.pathname, currentPage, resourceType, serverSearchQuery, selectedTags, partnerId, fetchResources]);

  useEffect(() => {
    getCurrentType();
  }, [getCurrentType]);

  useEffect(() => {
    return () => {
      if (abortController) {
        abortController.abort();
      }
    };
  }, [abortController]);

  // Improved debounced server search that respects user typing
  useEffect(() => {
    if (isTyping) {
      const timer = setTimeout(() => {
        setIsTyping(false);
        applyFilters({ q: searchQuery, partner: '' }); // a text search is not a partner search
      }, 800);

      return () => clearTimeout(timer);
    }
  }, [searchQuery, isTyping]);

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSearchChange = (query: string) => {
    setSearchQuery(query);
    setIsTyping(true);

    if (abortController) {
      abortController.abort();
      setAbortController(null);
    }
  };

  const handleSearchConfirm = () => {
    setIsTyping(false);
    applyFilters({ q: searchQuery, partner: '' }); // a text search is not a partner search
  };

  // Issue #21 fix: filter by the partner link string the model declares
  // (e.g. "deepimagej/deepimagej") instead of keyword-matching on tags,
  // which would include incompatible models. The actual link prefix is
  // derived in `partnerLinkFromId` above; here we just store the raw
  // partner id so it can be reflected in the URL as `?partner=<id>`.
  const handlePartnerClick = useCallback((id: string) => {
    const normalizedId = id.toLowerCase();
    // The box is CLEARED, not set to the partner's name. It used to show "ilastik" while the
    // address carried no `q` at all, so the box, the address and the results disagreed. The
    // partner filter is shown by the partner control itself.
    setSearchQuery('');
    setIsTyping(false);
    // One write: query, tags and partner together, and the page reset is inside it. Calling
    // setCurrentPage(1) after this was the same second-write bug removed from the debounce,
    // and it is why clicking a partner stopped filtering: react-router hands the updater the
    // params captured at render, so the second write started from the old ones and dropped the
    // partner that had just been set.
    applyFilters({ q: '', tags: [], partner: normalizedId });
    // Depends on applyFilters. The empty list here held the FIRST render's closures, so even
    // without the second write it would have written back stale parameters.
  }, [applyFilters]);

  // Selecting a tag TOGGLES it, so several tags can be active at once and they narrow
  // together. It used to replace the whole selection with the one tag just clicked, which is
  // why only one tag could ever be filtered on even though the state is a list and the URL
  // already carries a comma-separated set.
  //
  // It also no longer copies the tag into the search box. Doing that made the box and the URL
  // disagree about what was being filtered, and with word-based search it filtered twice: once
  // by the tag and again by requiring every word of the tag's text to match.
  const handleTagSelect = (tag: string) => {
    setIsTyping(false);
    applyFilters({ tags: toggleTag(selectedTags, tag), partner: '' });
  };

  // Empty the whole selection in ONE write. Not a loop over handleTagSelect: every call builds
  // its list from the `selectedTags` captured at this render, so N calls would each start from
  // the same list and only the last would land. That is the stale-closure bug that once stopped
  // the partner filter working, and a loop here would reproduce it exactly.
  //
  // `partner` is left alone rather than cleared. It cannot be set while tags are, because
  // handleTagSelect clears it, so there is nothing to clear; writing `partner: ''` here would
  // only make this look like it owns a filter it does not.
  const handleClearTags = useCallback(() => {
    setIsTyping(false);
    applyFilters({ tags: [] });
  }, [applyFilters]);

  const totalPages = Math.ceil(totalItems / itemsPerPage);

  // WHERE THE FIRST CARD'S LEFT EDGE IS, in this row's own coordinates. The BioEngine button is
  // centred between that edge and the search box (see the long note beside the button), and the
  // edge cannot be written as a class because the card grid hands its undividable leftover width
  // to the first item as an auto margin that changes with the viewport.
  //
  // 32px is the value when that margin is zero, which is what the grid does at 1280. It is the
  // starting value only: the layout effect below replaces it before the first paint.
  const searchRowRef = useRef<HTMLDivElement | null>(null);
  const cardGridRef = useRef<HTMLDivElement | null>(null);
  // The first column, held by a ref this component sets itself rather than found by a class
  // name. It used to be `grid.querySelector('.MuiGrid-item')`, which is MUI's own class: if an
  // upgrade renames or drops it the lookup returns null, the measurement is skipped, and the
  // button silently keeps its 32px starting inset, which is the exact misplacement this
  // measurement exists to fix. Nothing would have gone red, because the cases that stub the
  // box also supplied the class. A ref cannot be renamed out from under us by a dependency.
  const firstCardItemRef = useRef<HTMLDivElement | null>(null);
  const [bioEngineBandLeft, setBioEngineBandLeft] = useState(32);

  const measureBioEngineBand = useCallback(() => {
    const row = searchRowRef.current;
    const grid = cardGridRef.current;
    if (!row || !grid) return;
    // The grid item's own first child IS the card: the item is the column, padded, and the card
    // fills its content box. Taking the item instead would land 16px left of the visible border.
    const item = firstCardItemRef.current;
    const card = (item?.firstElementChild as HTMLElement | null) || (item as HTMLElement | null);
    if (!card) return;
    const left = card.getBoundingClientRect().left - row.getBoundingClientRect().left;
    // jsdom reports every box as 0x0, and a width change mid-measure can read negative. Keep the
    // last good value rather than slamming the button to the row's edge.
    if (!Number.isFinite(left) || left <= 0) return;
    setBioEngineBandLeft(Math.round(left * 10) / 10);
  }, []);

  useLayoutEffect(() => {
    if (!type || !PAGES_WITH_BIOENGINE_BUTTON.has(type)) return;
    measureBioEngineBand();
    const grid = cardGridRef.current;
    if (!grid || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureBioEngineBand);
    observer.observe(grid);
    return () => observer.disconnect();
    // `resources` and `loading` are in the list because the skeletons and the real cards are
    // different elements: the first card after a fetch is a new node, and the measurement has to
    // be taken again on the node that is actually on screen.
  }, [type, measureBioEngineBand, resources, loading]);

  return (
    <div className="w-full">
      <div className="max-w-[1400px] mx-auto px-2 sm:px-4 md:px-4 lg:px-4">
        {/* Enhanced separator line with gradient and shadow.
            Its bottom margin collapses with PartnerScroll's top margin, so this pair is what
            sets the gap between the navigation bar and the "BioImage Model Zoo" title. Both
            were halved to bring the model cards closer to the fold; change them together. */}
        <div className="relative w-full mb-4 sm:mb-6">
          <div className="w-full h-px bg-gradient-to-r from-transparent via-blue-300/50 to-transparent"></div>
          <div className="absolute inset-0 w-full h-px bg-gradient-to-r from-transparent via-purple-200/30 to-transparent transform translate-y-0.5"></div>
          {/* Subtle shadow line */}
          <div className="absolute inset-0 w-full h-2 bg-gradient-to-b from-blue-50/20 to-transparent transform translate-y-1"></div>
        </div>

        {/* Non-blocking top progress bar while fetching (but not when just typing).
            Replaces the old full-screen blocking overlay: content stays visible so
            the page never blanks out, which is far faster to the eye under load. */}
        {loading && !isTyping && (
          <LinearProgress
            sx={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 50, height: 2 }}
          />
        )}

        <div className="community-partners mb-4">
          <div className="partner-logos">
            <PartnerScroll onPartnerClick={handlePartnerClick} />
          </div>
        </div>

        {/* Hero Slogan Section */}
        <div className="text-center px-2 sm:px-0">

          <p className="text-base sm:text-lg md:text-xl font-medium mb-2 bg-gradient-to-r from-blue-600 via-purple-600 to-cyan-600 bg-clip-text text-transparent">
            Discover, explore, and deploy cutting-edge bioimage analysis models
          </p>

        </div>

        {/* An active partner filter has to be visible on the page, not only in the address.
            Clicking a partner narrows the grid to a fraction of the collection, and nothing said
            so: the partner row auto-rotates and drops the hover highlight, and the search box is
            deliberately left empty now. A review took screenshots of 30 of 185 models showing
            with no indication why. This is the same thing the tag badge does, for partners. */}
        {partnerId && (
          <div className="flex justify-center mb-4">
            <span
              data-testid="active-partner"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-blue-50/90 border border-blue-300/70 text-blue-700 text-sm font-medium"
            >
              Showing {type ? RESOURCE_PLURAL[type] : 'items'} from {partnerEntry?.name || partnerId}
              <button
                type="button"
                data-testid="clear-partner"
                onClick={() => applyFilters({ partner: '' })}
                aria-label={`Stop filtering by ${partnerEntry?.name || partnerId}`}
                title="Clear this filter"
                className="ml-0.5 h-5 w-5 rounded-full hover:bg-blue-200/70 flex items-center justify-center text-blue-800"
              >
                &times;
              </button>
            </span>
          </div>
        )}

        <div ref={searchRowRef} className="relative mb-4 sm:mb-5">
          {/* The zoo illustration sits beside the search row, with its BOTTOM edge lined up with
              the search box. This container's height is now exactly the row's height, so
              `bottom-0` IS that alignment, and it holds at any width without a magic offset.

              It only appears from 1360px up, which is where it stops touching the row. Both the
              row and the container are centred and capped, so the clearance is arithmetic, not
              taste: the row is `max-w-3xl` (768px), the artwork is 256px wide pinned 8px from
              the right of a `max-w-[1400px]` container, and the gap between them is a constant
              36px once the container is capped. Pinning it 40px from the right instead, which is
              what it used to be, leaves exactly 4px at every width above 1400 and a longer
              placeholder or a wider tag button would eat it.

              Below 1360 it is hidden rather than shrunk. Measured at 768 and 1024 before this
              change, the trees were drawn straight through the search field. It is decorative,
              so dropping it where it does not fit beats that. */}
          <div
            className="hidden min-[1360px]:block absolute right-2 bottom-0 w-64 h-64 bg-contain bg-no-repeat bg-right-bottom opacity-20 pointer-events-none"
            style={{
              backgroundImage: 'url(/static/img/zoo-background.svg)'
            }}
          />

          {/* THE BIOENGINE BUTTON, on Applications only, replacing the agent button there.

              BELOW THE PIN WIDTH it sits here in normal flow, above the search row, so it
              stacks between the tagline and the search bar. The owner looked at that stacking
              at 768 and at 390 and accepted it as it is.

              FROM THE PIN WIDTH UP it leaves the flow and occupies the FREE SPACE to the left
              of the search box, which is what this positioning says rather than a nudge:

                left: cardLeft              the left edge of the FIRST CARD, measured. See
                                            below for why this is not `left-0`
                right-[calc(50%+336px)]     the search input's left edge. The input is 672px
                                            (`max-w-2xl`) centred in this row, so its left edge
                                            is exactly 336px left of this box's centre
                justify-center              so the BUTTON's centre is the midpoint of that free
                                            space, which is what the owner asked for, and it
                                            stays the midpoint at any width without arithmetic
                items-end + inset to the    bottom-aligned with the search bar. This container's
                row's own bottom            height IS the search row's height (see the note on
                                            the illustration above, which relies on the same
                                            fact), so the bottom edge here is the search box's
                                            bottom edge

              WHY THE LEFT EDGE IS MEASURED AND NOT `left-0`. The free space the owner named
              runs from the first card's left edge, and the first card is NOT flush with this
              row. The card grid is a wrapping flex container whose items are capped at 320px,
              so whatever the row cannot divide into whole columns is handed back as an auto
              margin on the first item, and that margin changes with the viewport: measured 0px
              at 1280, 2.7px at 1024, 15.3px at 1100 and 29px at 1440, putting the card's left
              edge at 32, 34.7, 47.3 and 61px. A constant inset is therefore wrong at most
              widths, and `left-0` was wrong by 12.4px at 1440, which is what the owner saw.
              `measureBioEngineBand` reads the card's own box in a layout effect, before paint,
              and a ResizeObserver re-reads it on every width change.

              WHY 1120px AND NOT `lg`, measured rather than guessed. Centring in that free
              space only means anything while the button FITS in it. The band is 141.3px wide
              at 1024 and the rendered button is 148.5px, so pinning it at `lg` makes it
              overhang the search box by about 3.6px, and a classic scrollbar takes another
              15px of layout width from a window that still matches the query. Measured band
              widths: 141.3 at 1024, 160 at 1080, 173.3 at 1120, 232 at 1200. 1120 is the first
              round step whose clearance (12.4px a side, 9.9px measured in a real window with a
              classic scrollbar) survives that, so that is the width from which it is pinned,
              and below it the layout is the stacked one.

              `z-10` IS LOAD BEARING, and it is not defensive. Without it this button is
              DRAWN BUT NOT CLICKABLE. The search box's own wrapper is `position: relative` and
              comes LATER in the DOM, and with both at `z-index: auto` the later one paints on
              top. Measured before the fix with `document.elementFromPoint` at the button's own
              centre at 1440: the hit was the search row's div, not the button, so hovering
              never fired and a click would have gone to the row. No screenshot shows this,
              because the button renders perfectly either way. */}
          {type && PAGES_WITH_BIOENGINE_BUTTON.has(type) && (
            <div
              data-testid="open-bioengine-band"
              style={{ left: bioEngineBandLeft }}
              className="mb-3 flex justify-center min-[1120px]:mb-0 min-[1120px]:absolute min-[1120px]:inset-y-0 min-[1120px]:right-[calc(50%+336px)] min-[1120px]:items-end min-[1120px]:z-10"
            >
              <OpenBioEngineButton />
            </div>
          )}
          <div className="relative max-w-3xl mx-auto w-full px-2 sm:px-0">
            {/* The SEARCH BOX is the only thing in normal flow here, and it is centred, so its
                centre is the page's centre at every width. The button and the tag filter hang
                off its sides as absolutely positioned satellites, which is what makes "adding
                the button must not push the search bar off centre" true by construction rather
                than by arithmetic that a longer label could break.

                They only do that from `lg` up, and the threshold is measured rather than
                chosen. The box is 672px wide (`max-w-2xl`), so the space to its left is
                (viewport - 672) / 2: 384px at 1440, 176px at 1024, and 48px at 768. The button
                is 149px wide and wants 8px of gap plus 8px of viewport margin, so it needs
                165px. It fits at 1024 with 11px to spare and cannot fit at 768.

                Below `lg` only ONE satellite returns to normal flow. The button goes above the
                box, and the FILTER STAYS BESIDE IT, sharing a row with the search input at 768
                and at 390. Both are `h-12`, so they line up without either being told a height
                here.

                That costs a property the earlier spec asked for, and it is worth naming rather
                than discovering later. Below `lg` the search input is no longer centred on the
                page: the row holding it and the 48px filter plus an 8px gap is centred, so the
                input's own centre sits 28px to the left of the page centre. The two cannot both
                be true at once, and the shared row was chosen after seeing the alternative,
                which put the filter on a line of its own below the box. From `lg`
                up nothing changes: the input is the only thing in normal flow and its centre is
                the page centre exactly. */}
            <div className="relative mx-auto w-full max-w-2xl">
              {/* First in the DOM as well as to the left, so it is also first in the keyboard
                  order.

                  Three of the four pages. This component renders /models, /datasets,
                  /applications and /notebooks, and the owner asked for an identical top
                  section on the first three. Notebooks was not named and is left as it is. */}
              {type && PAGES_WITH_AGENT_BUTTON.has(type) && (
                <div className="mb-2 lg:mb-0 lg:absolute lg:right-full lg:top-0 lg:mr-2">
                  <CopyAgentInstructions />
                </div>
              )}
              {/* The search box and the filter share this row below `lg`. From `lg` up it
                  becomes a plain block again and the filter leaves the flow, so the box is
                  alone and centred. `items-center` rather than a height: both children are
                  already `h-12` (SearchBar's input, TagSelection's trigger), and repeating a
                  height here would be a third place to keep in step. */}
              <div className="flex items-center gap-2 lg:block lg:gap-0">
                <SearchBar
                  value={searchQuery}
                  onSearchChange={handleSearchChange}
                  onSearchConfirm={handleSearchConfirm}
                  placeholder={type ? SEARCH_PLACEHOLDER[type] : undefined}
                  // `min-w-0` is load-bearing on a flex child: without it the input's intrinsic
                  // width wins over `flex-1` and the row overflows at 390 instead of the input
                  // shrinking. No `mx-auto` and no vertical margin of its own: the centring is
                  // done by the wrapper above, and the `m-4` was part of the gap above and
                  // below the search row that this change removes.
                  wrapperClassName="min-w-0 flex-1 lg:w-full"
                />
                <div className="shrink-0 lg:absolute lg:left-full lg:top-0 lg:ml-2">
                  <TagSelection
                    onTagSelect={handleTagSelect}
                    selectedTags={selectedTags}
                    onClearTags={handleClearTags}
                    // Here the panel is a multi-select, so it stays open across picks. The
                    // model editor uses the same component as a one-shot picker and keeps the
                    // default. See the prop's own note for why the two differ.
                    closeOnSelect={false}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* The "Run BioImage Models with BioEngine" panel that used to sit here, between the
            search row and the grid on /applications only, was removed so that Models, Datasets
            and Applications share one identical top section. Nothing about the BioEngine route
            or its pages is changed.

            That removal left a gap this file used to record: the panel had been the only control
            on these pages reaching the BioEngine route, the other entry point is in the account
            menu, and that needs a signed-in user, so a signed-out visitor had no in-page route
            to it at all. The BioEngine button in the hero above closes that gap for Applications.
            Models and Datasets still have no in-page route to the BioEngine, which is deliberate:
            the owner asked for the button on Applications only. */}

        {/* First load with no results yet -> skeleton grid so structure appears
            instantly. Refetching with results already on screen -> keep them
            visible and dimmed (stale-while-revalidate) instead of clearing. */}
        <div
          ref={cardGridRef}
          style={{
            opacity: loading && !isTyping && resources.length > 0 ? 0.55 : 1,
            transition: 'opacity 200ms ease-out',
            pointerEvents: loading && !isTyping && resources.length > 0 ? 'none' : 'auto',
          }}
        >
          <Grid container spacing={2} sx={{ padding: { xs: 0.5, sm: 1, md: 2 } }}>
            {loading && resources.length === 0
              ? Array.from({ length: itemsPerPage }).map((_, index) => (
                  <Grid
                    item
                    key={`skeleton-${index}`}
                    ref={index === 0 ? firstCardItemRef : undefined}
                    data-testid={index === 0 ? 'first-card-item' : undefined}
                    xs={12}
                    sm={6}
                    md={4}
                    lg={3}
                    sx={{
                      minWidth: { xs: 'auto', sm: 280 },
                      maxWidth: { xs: '100%', sm: 320 },
                      margin: '0 auto'
                    }}
                  >
                    <ArtifactCardSkeleton />
                  </Grid>
                ))
              : resources.map((artifact, index) => (
                  <Grid
                    item
                    key={artifact.id}
                    ref={index === 0 ? firstCardItemRef : undefined}
                    data-testid={index === 0 ? 'first-card-item' : undefined}
                    xs={12}
                    sm={6}
                    md={4}
                    lg={3}
                    sx={{
                      minWidth: { xs: 'auto', sm: 280 },
                      maxWidth: { xs: '100%', sm: 320 },
                      margin: '0 auto',
                      // Staggered entrance, capped at 8 cards so later rows are
                      // not held back; disabled under reduced-motion.
                      animation: `${fadeInUp} 300ms ease-out both`,
                      animationDelay: `${Math.min(index, 7) * 40}ms`,
                      '@media (prefers-reduced-motion: reduce)': {
                        animation: 'none',
                      },
                    }}
                  >
                    <ArtifactCard artifact={artifact} />
                  </Grid>
                ))}
          </Grid>
        </div>

        {totalPages > 1 && (
          <Pagination
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={totalItems}
            onPageChange={handlePageChange}
          />
        )}
      </div>
    </div>
  );
};

export default ArtifactGrid;
