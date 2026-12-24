import React, { useEffect, useRef, useState } from 'react';
import { ClipboardDocumentCheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { ReviewChecklistState } from '../hooks/useReviewChecklist';
import { MarkControl, MarkLegend } from './ReviewMarkControl';

interface ReviewChecklistPanelProps {
  checklist: ReviewChecklistState;
  /** Opens the dialog that turns the marks into a review comment. */
  onWriteReview: () => void;
}

/**
 * The checklist itself, with no opinion about where it sits.
 *
 * Rendered twice by the panel below, once in the sticky column and once in the narrow-screen
 * drawer. Two renders of one component rather than two components, so a reviewer on a laptop and
 * a reviewer on a phone are marking the same list through the same control.
 */
const ChecklistBody: React.FC<{ checklist: ReviewChecklistState }> = ({ checklist }) => (
  <div className="space-y-4">
    {checklist.sections.map(section => (
      <div key={section.title} className="bg-gray-50 rounded-lg p-3">
        <h4 className="text-sm font-medium text-gray-900 mb-3">{section.title}</h4>
        <div className="space-y-3">
          {section.items.map(item => (
            <div key={item.key}>
              {/* LABEL ABOVE THE CONTROL, not beside it. The dialog puts them side by side and
                  has the width for it. This column does not: at 1280 the three buttons leave
                  about 120px for the text, and "Tags are relevant and help in discovery" came
                  out over four lines. Stacked, the label gets the whole column. */}
              <div className="space-y-1.5">
                <span className="block text-sm text-gray-700">{item.label}</span>
                <MarkControl
                  itemKey={item.key}
                  label={item.label}
                  mark={checklist.marks[item.key]}
                  onSet={checklist.setMark}
                />
              </div>
              {/* Sub-items appear once their parent has been looked at, under any mark: a
                  reviewer marking the parent a problem is exactly who needs to say WHICH part
                  of it. Same rule as the dialog, because it is the same checklist. */}
              {item.subItems && checklist.marks[item.key] !== undefined && (
                <div className="ml-6 mt-2 space-y-2">
                  {item.subItems.map(subItem => (
                    <div key={subItem.key} className="space-y-1.5">
                      <span className="block text-sm text-gray-600">{subItem.label}</span>
                      <MarkControl
                        itemKey={subItem.key}
                        label={subItem.label}
                        mark={checklist.marks[subItem.key]}
                        onSet={checklist.setMark}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    ))}
  </div>
);

/** The heading, the legend, the progress line and the button, above the list in both places. */
const ChecklistHeader: React.FC<{
  checklist: ReviewChecklistState;
  headingId: string;
  onWriteReview: () => void;
  onClose?: () => void;
}> = ({ checklist, headingId, onWriteReview, onClose }) => (
  <div className="border-b border-gray-200 pb-3 mb-3">
    <div className="flex items-start justify-between gap-2">
      <h3 id={headingId} className="flex items-center gap-2 text-base font-semibold text-gray-900">
        <ClipboardDocumentCheckIcon className="h-5 w-5 text-blue-600" aria-hidden="true" />
        Review Checklist
      </h3>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the review checklist"
          className="rounded p-1 text-gray-400 transition-colors duration-150 ease-out hover:bg-gray-100 hover:text-gray-600 active:scale-[0.97]"
        >
          <XMarkIcon className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
    </div>

    <p className="mt-2 text-xs text-gray-500">
      Mark each item as you find it. Only the items you mark as a problem are asked of the
      uploader, and items you leave unmarked are not reported either way.
    </p>

    <MarkLegend className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500" />

    <p className="mt-3 text-sm font-medium text-gray-700" data-testid="review-checklist-progress">
      {checklist.checked} of {checklist.total} checked
    </p>
    <div className="mt-1 h-1.5 w-full rounded-full bg-gray-200">
      <div
        className="h-1.5 rounded-full bg-blue-600 transition-[width] duration-200 ease-out"
        style={{ width: `${checklist.total ? (checklist.checked / checklist.total) * 100 : 0}%` }}
      />
    </div>

    <button
      type="button"
      onClick={onWriteReview}
      className="mt-3 w-full rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm transition-colors duration-150 ease-out hover:bg-blue-500 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
    >
      Write the review
    </button>
  </div>
);

/**
 * The checklist beside the model, instead of at the bottom of the page.
 *
 * Reviewing a model means looking at the model: the cover images, the documentation, the weights,
 * the sample data. The checklist used to be reachable only through a dialog that covered exactly
 * the thing being reviewed, so marking an item meant remembering what you had just seen. Here it
 * stays in view and is marked as each item is found.
 *
 * Two surfaces, one state:
 * - at 1280px and wider, a sticky right-hand column that scrolls on its own when it is taller
 *   than the window, leaving the model readable beside it;
 * - below that, a button that opens the same list as a drawer over the page. NOT the bottom of
 *   the page again, which is the arrangement this replaces.
 *
 * The marks live above this component (see useReviewChecklist), so switching to the Files tab
 * and back does not lose them.
 */
const ReviewChecklistPanel: React.FC<ReviewChecklistPanelProps> = ({ checklist, onWriteReview }) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);

  /**
   * The drawer covers the page, so it has to behave like a dialog for someone on a keyboard.
   * Without this, opening it left focus on the button underneath the overlay: Tab walked through
   * the page behind it, and Escape did nothing. Focus moves in on open, is kept inside while it
   * is open, and goes back to the button that opened it on close.
   */
  useEffect(() => {
    if (!drawerOpen) return;
    const opened = document.activeElement as HTMLElement | null;
    drawerRef.current?.focus();
    return () => {
      // Back to the button, unless the page moved focus somewhere deliberate in the meantime
      // (the Write the review dialog takes it, and must keep it).
      const active = document.activeElement;
      if (!active || active === document.body || active === opened) {
        openerRef.current?.focus();
      }
    };
  }, [drawerOpen]);

  const onDrawerKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setDrawerOpen(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const drawer = drawerRef.current;
    if (!drawer) return;
    // Array.from, not a spread. The repository's TypeScript target does not allow iterating a
    // NodeList directly, and the src/ type gate catches it.
    const focusable = Array.from(
      drawer.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'
      )
    ).filter(element => element.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === drawer)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      {/* Wide screens: a column beside the model that does not move when the page scrolls.

          FIXED, NOT STICKY, and that is the whole point of this block. `position: sticky`
          resolves against the nearest ancestor that establishes a scrollport, and the edit page
          wraps its content in three of them (`overflow-hidden`, `overflow-hidden`,
          `overflow-auto`). None of those three ever scrolls: they grow to fit their content, and
          it is the WINDOW that scrolls. A sticky element inside a box that never scrolls never
          sticks, so the panel scrolled off the top of the screen with everything else, measured
          at 1440x900: top 121 at scroll 0, top -279 at scroll 400, gone entirely at the bottom
          of the page. Making those ancestors scroll would change how the whole edit page scrolls
          on every tab, which is a much larger change than this one. Taking the panel out of flow
          instead keeps the fix inside the review tab.

          The spacer below it is what reserves the column in the layout, so the model content
          beside it keeps its width. `right-6` matches the wrapper's `xl:px-6`, and `top-20`
          clears the site navigation, which is sticky at 64px tall. */}
      <div className="hidden xl:block xl:w-80 2xl:w-96 xl:shrink-0" data-testid="review-checklist-spacer">
        <aside
          aria-labelledby="review-checklist-heading"
          data-testid="review-checklist-panel"
          className="fixed top-20 right-6 z-30 w-80 2xl:w-96 max-h-[calc(100vh-6rem)] overflow-y-auto rounded-lg bg-white p-4 shadow"
        >
          <ChecklistHeader
            checklist={checklist}
            headingId="review-checklist-heading"
            onWriteReview={onWriteReview}
          />
          <ChecklistBody checklist={checklist} />
        </aside>
      </div>

      {/* Narrow screens: a button, and the same list as a drawer. */}
      <button
        type="button"
        ref={openerRef}
        onClick={() => setDrawerOpen(true)}
        data-testid="review-checklist-open"
        className="xl:hidden fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg transition-colors duration-150 ease-out hover:bg-blue-500 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      >
        <ClipboardDocumentCheckIcon className="h-5 w-5" aria-hidden="true" />
        Review Checklist
        <span className="rounded-full bg-blue-500 px-2 py-0.5 text-xs font-medium">
          {checklist.checked}/{checklist.total}
        </span>
      </button>

      {drawerOpen && (
        <div className="xl:hidden fixed inset-0 z-50">
          <div
            className="absolute inset-0 bg-gray-500 bg-opacity-75"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            onKeyDown={onDrawerKeyDown}
            aria-labelledby="review-checklist-drawer-heading"
            data-testid="review-checklist-drawer"
            className="absolute inset-y-0 right-0 w-full max-w-md overflow-y-auto bg-white p-4 shadow-xl focus:outline-none"
          >
            <ChecklistHeader
              checklist={checklist}
              headingId="review-checklist-drawer-heading"
              onWriteReview={() => {
                setDrawerOpen(false);
                onWriteReview();
              }}
              onClose={() => setDrawerOpen(false)}
            />
            <ChecklistBody checklist={checklist} />
          </aside>
        </div>
      )}
    </>
  );
};

export default ReviewChecklistPanel;
