import React, { useEffect, useRef } from 'react';

interface UnsavedChangesDialogProps {
  /** How many edited files would be lost. Shown so the warning is concrete. */
  count: number;
  /** Stay on the page. Also the Escape, backdrop and default-focus action. */
  onCancel: () => void;
  /** Leave and throw the browser-held edits away. */
  onDiscard: () => void;
  /**
   * Save the changes and then leave. The third option the design requires.
   *
   * OPTIONAL, and omitted rather than disabled when a Save cannot succeed. Offering a Save that
   * will be refused the moment it is pressed is worse than not offering one: the user picks the
   * option that keeps their work, the Save fails, and they are back at the same dialog having
   * been told the safe choice was available. When it is omitted the reason is shown instead, so
   * the absence is explained rather than silent.
   */
  onSave?: () => void;
  /** Why no Save is offered. Shown only when `onSave` is absent. */
  saveUnavailableReason?: string;
  /** Something in the review tab is not posted or saved yet, and would be lost as well. */
  hasWritten?: boolean;
  /** Asked before the first publish of a draft, not before leaving. `onDiscard` publishes then. */
  beforePublish?: boolean;
  /** Set while the changes are on their way to the server. Leaving then is not offered at all. */
  sending?: 'published' | 'saved';
}

/**
 * Asked before leaving edit mode with edits that exist only in this browser.
 *
 * Edits made in edit mode are held locally until Save, so leaving the page is
 * the one moment they can be lost with nothing in Hypha to recover from.
 * `beforeunload` covers closing the tab, but it does NOT fire for in-app
 * navigation under a HashRouter, which is how the Back button leaves this page.
 * This dialog covers that path.
 *
 * Keeping the edits is the safe side, so it is the primary button, it takes
 * initial focus, and it is what Escape and a backdrop click do. Discarding is
 * the destructive side and is styled as such, never as the default.
 */
const UnsavedChangesDialog: React.FC<UnsavedChangesDialogProps> = ({
  count,
  onCancel,
  onDiscard,
  onSave,
  saveUnavailableReason,
  hasWritten = false,
  beforePublish = false,
  sending,
}) => {
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    keepRef.current?.focus();
  }, []);

  // Escape resolves to the SAFE side. A dialog whose dismissal destroys work is
  // a trap: the one key people press to make a dialog go away must not be the
  // one that throws the edits away.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  const files = count === 1 ? '1 file' : `${count} files`;

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 animate-fadeIn"
      onClick={onCancel}
      role="presentation"
    >
      <div
        className="bg-white rounded-2xl shadow-lg max-w-md w-full mx-4 border border-gray-200 animate-scaleIn"
        onClick={(e) => e.stopPropagation()}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-changes-title"
        aria-describedby="unsaved-changes-body"
      >
        <div className="p-6 border-b border-gray-200/70">
          <div className="flex items-center">
            <div className="w-10 h-10 bg-amber-100 rounded-xl flex items-center justify-center mr-3">
              <svg className="w-6 h-6 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
            </div>
            <h3 id="unsaved-changes-title" className="text-lg font-semibold text-gray-800">
              {sending ? 'Please wait' : beforePublish ? 'Publish without posting?' : count > 0 ? 'Leave without publishing?' : 'Leave without posting?'}
            </h3>
          </div>
        </div>

        <div className="p-6">
          <p id="unsaved-changes-body" className="text-sm text-gray-600">
            {sending ? (
              `Your changes are being ${sending} right now. Please stay on this page until that is done.`
            ) : beforePublish ? (
              'What you have written in the review tab has not been posted or saved yet. After this publish it cannot be posted any more.'
            ) : count === 0 ? (
              'If you leave now, what you have written in the review tab will be lost. It has not been posted or saved yet.'
            ) : (
              <>
                If you leave now, your changes will be lost. You have changes to{' '}
                <span className="font-medium text-gray-800">{files}</span>, held in this browser only,
                so the published model keeps its current files.
                {hasWritten && ` What you have written in the review tab will be lost ${onSave ? 'either way' : 'as well'}. It has not been posted or saved yet.`}
              </>
            )}
          </p>
          {!sending && !onSave && saveUnavailableReason && (
            <p className="mt-3 text-sm text-amber-700">
              {saveUnavailableReason}
            </p>
          )}
        </div>

        {/*
          Publish, Discard and Stay.

          The labels used to spell out the whole action, on the reasoning that a bare "Save" here
          could be mistaken for the Save control on the page behind the dialog. Two things removed
          that objection. The page's control is called Publish now, so there is one word for one
          outcome rather than two words for two controls that both published. And pressing Publish
          here no longer publishes: it opens the confirmation dialog, which lists the files and
          says there is no undo, so this is not the last thing a user sees before an irreversible
          step.
        */}
        <div className="px-6 pb-6 flex justify-end gap-3">
          {!sending && (
            <button
              type="button"
              onClick={onDiscard}
              className="px-5 py-2.5 text-red-600 bg-white border border-red-200 rounded-xl hover:bg-red-50 transition-transform duration-150 ease-out active:scale-[0.97]"
            >
              {beforePublish ? 'Publish anyway' : 'Discard'}
            </button>
          )}
          {!sending && onSave && (
            <button
              type="button"
              onClick={onSave}
              className="px-5 py-2.5 text-blue-700 bg-white border border-blue-200 rounded-xl hover:bg-blue-50 transition-transform duration-150 ease-out active:scale-[0.97]"
            >
              Publish
            </button>
          )}
          <button
            type="button"
            ref={keepRef}
            onClick={onCancel}
            className="px-5 py-2.5 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-transform duration-150 ease-out active:scale-[0.97]"
          >
            Stay
          </button>
        </div>
      </div>
    </div>
  );
};

export default UnsavedChangesDialog;
