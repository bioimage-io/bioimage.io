import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { toggleTag } from '../utils/modelSearch';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useHyphaStore } from '../store/hyphaStore';
import { partnerService } from '../services/partnerService';
import SearchBar from './SearchBar';
import ArtifactCard from './ArtifactCard';
import ArtifactCardSkeleton from './ArtifactCardSkeleton';
import PartnerScroll from './PartnerScroll';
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
  const navigate = useNavigate();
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

  const totalPages = Math.ceil(totalItems / itemsPerPage);

  return (
    <div className="w-full">
      <div className="max-w-[1400px] mx-auto px-2 sm:px-4 md:px-4 lg:px-4">
        {/* Enhanced separator line with gradient and shadow */}
        <div className="relative w-full mb-8 sm:mb-12">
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

        <div className="relative mb-6 sm:mb-8">
          <div
            className="absolute right-2 sm:right-10 -bottom-6 w-32 h-32 sm:w-64 sm:h-64 bg-contain bg-no-repeat bg-right-bottom opacity-20 pointer-events-none"
            style={{
              backgroundImage: 'url(/static/img/zoo-background.svg)'
            }}
          />
          <div className="max-w-3xl mx-auto w-full px-2 sm:px-0">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="flex-1 min-w-0">
                <SearchBar
                  value={searchQuery}
                  onSearchChange={handleSearchChange}
                  onSearchConfirm={handleSearchConfirm}
                  placeholder={type ? SEARCH_PLACEHOLDER[type] : undefined}
                />
              </div>
              <div className="flex-none self-center sm:self-auto">
                <TagSelection
                  onTagSelect={handleTagSelect}
                  selectedTags={selectedTags}
                />
              </div>
            </div>
          </div>
        </div>

        {/* BioEngine Button - Only show for applications */}
        {resourceType === 'application' && (
          <div className="max-w-3xl mx-auto mb-6 sm:mb-8 px-2 sm:px-0">
            <div className="bg-gradient-to-r from-blue-50 to-purple-50 border-2 border-blue-200 rounded-2xl p-4 sm:p-6 shadow-sm hover:shadow-md transition-all duration-200">
              <div className="flex flex-col sm:flex-row items-start sm:items-center sm:justify-between gap-4">
                <div className="flex items-center">
                  <div className="w-12 h-12 bg-white rounded-xl flex items-center justify-center mr-4 shadow-md p-1">
                    <img src="/static/img/bioengine-icon.svg" alt="BioEngine" className="w-10 h-10" />
                  </div>
                  <div>
                    <h3 className="text-lg font-semibold text-gray-800 mb-1">
                      Run BioImage Models with BioEngine
                    </h3>
                    <p className="text-sm text-gray-600">
                      Bring bioimage models locally, on-premise or in the cloud. We support laptops, workstations, HPC clusters, and cloud platforms.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => navigate('/bioengine')}
                  className="w-full sm:w-auto sm:ml-2.5 px-6 py-3 bg-gradient-to-r from-blue-600 to-purple-600 text-white font-semibold rounded-xl hover:from-blue-700 hover:to-purple-700 shadow-md hover:shadow-lg transition-all duration-200 transform hover:scale-105 flex items-center justify-center"
                >
                  <span className="mr-2">Launch BioEngine</span>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* First load with no results yet -> skeleton grid so structure appears
            instantly. Refetching with results already on screen -> keep them
            visible and dimmed (stale-while-revalidate) instead of clearing. */}
        <div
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
