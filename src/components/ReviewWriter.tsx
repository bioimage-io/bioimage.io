import React from 'react';
import { Dialog, Transition } from '@headlessui/react';
import { Fragment } from 'react';
import { ClipboardDocumentCheckIcon } from '@heroicons/react/24/outline';
import { generateReviewComment } from '../utils/reviewComment';
import { MarkControl, MarkLegend } from './ReviewMarkControl';
import { ReviewChecklistState, useReviewChecklist } from '../hooks/useReviewChecklist';

interface ReviewWriterProps {
  onSubmit: (comment: string) => void;
  isOpen: boolean;
  onClose: () => void;
  /**
   * The checklist the panel beside the model is marking. Passed in so the dialog opens on what
   * the reviewer has already ticked rather than on an empty list: the two surfaces are one
   * checklist, and a reviewer who marks six items in the panel and then opens this dialog to
   * write the review must not have to mark them again.
   *
   * Optional, and the dialog keeps its own checklist when it is left out, so the dialog still
   * works on its own wherever the panel is not rendered.
   */
  checklist?: ReviewChecklistState;
}

const ReviewWriter: React.FC<ReviewWriterProps> = ({ onSubmit, isOpen, onClose, checklist }) => {
  // THREE STATES, NOT TWO. A plain checkbox made "unticked" mean a problem, a thing that does
  // not apply, and a thing nobody has looked at, all at once, and the generator turned all three
  // into demands on the uploader.
  const ownChecklist = useReviewChecklist();
  const active = checklist ?? ownChecklist;
  const { sections, marks, setMark, counts, additionalComments, setAdditionalComments } = active;

  const reviewComment = generateReviewComment(sections, marks, additionalComments);

  const handleSubmit = () => {
    // An empty checklist with no words posts nothing: "## Review Summary" on its own reads as a
    // review that found nothing, from a reviewer who did not look.
    if (!reviewComment) return;
    onSubmit(reviewComment);
    onClose();
    active.reset();
  };

  return (
    <Transition.Root show={isOpen} as={Fragment}>
      <Dialog as="div" className="relative z-50" onClose={onClose}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-300"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-200"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" />
        </Transition.Child>

        <div className="fixed inset-0 z-10 overflow-y-auto">
          <div className="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
            <Dialog.Panel className="relative transform overflow-hidden rounded-lg bg-white px-4 pb-4 pt-5 text-left shadow-xl transition-all sm:my-8 sm:w-full sm:max-w-4xl sm:p-6">
              <div>
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-blue-100">
                  <ClipboardDocumentCheckIcon className="h-6 w-6 text-blue-600" aria-hidden="true" />
                </div>
                <div className="mt-3 text-center sm:mt-5">
                  <Dialog.Title as="h3" className="text-base font-semibold leading-6 text-gray-900">
                    Review Checklist
                  </Dialog.Title>
                  <div className="mt-2">
                    <p className="text-sm text-gray-500">
                      Mark each item you checked. Only the items you mark as a problem are asked
                      of the uploader, and items you leave unmarked are not reported either way.
                    </p>
                    <MarkLegend className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-gray-500" />
                  </div>
                </div>
              </div>

              <div className="mt-4 max-h-[60vh] overflow-y-auto">
                <div className="space-y-6">
                  {sections.map((section) => (
                    <div key={section.title} className="bg-gray-50 rounded-lg p-4">
                      <h4 className="text-sm font-medium text-gray-900 mb-3">{section.title}</h4>
                      <div className="space-y-3">
                        {section.items.map((item) => (
                          <div key={item.key}>
                            <div className="flex items-start gap-2">
                              <MarkControl
                                itemKey={item.key}
                                label={item.label}
                                mark={marks[item.key]}
                                onSet={setMark}
                              />
                              <span className="text-sm text-gray-700 pt-1">{item.label}</span>
                            </div>
                            {/* Sub-items appear once their parent has been looked at, under any
                                mark: a reviewer marking the parent a problem is exactly who
                                needs to say WHICH part of it. */}
                            {item.subItems && marks[item.key] !== undefined && (
                              <div className="ml-6 mt-2 space-y-2">
                                {item.subItems.map((subItem) => (
                                  <div key={subItem.key} className="flex items-start gap-2">
                                    <MarkControl
                                      itemKey={subItem.key}
                                      label={subItem.label}
                                      mark={marks[subItem.key]}
                                      onSet={setMark}
                                    />
                                    <span className="text-sm text-gray-600 pt-1">{subItem.label}</span>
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

                <div className="mt-4">
                  <label htmlFor="additional-comments" className="block text-sm font-medium text-gray-700">
                    Additional Comments
                  </label>
                  <textarea
                    id="additional-comments"
                    rows={4}
                    className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm"
                    placeholder="Add any additional comments or specific feedback..."
                    value={additionalComments}
                    onChange={(e) => setAdditionalComments(e.target.value)}
                  />
                </div>
              </div>

              {/* What the review will say, before it is posted. The reviewer is about to put
                  their name to this, and the counts are the one thing they cannot see by
                  scrolling: how much of the checklist they actually marked. */}
              <p className="mt-4 text-xs text-gray-500" data-testid="review-summary-counts">
                {counts.problems} problem{counts.problems === 1 ? '' : 's'}
                {', '}{counts.ok} fine
                {', '}{counts.na} not applicable
                {counts.unmarked > 0 ? `, ${counts.unmarked} not reviewed` : ''}
                {'. '}
                {counts.problems === 0 && (counts.ok > 0 || counts.na > 0)
                  ? 'This review asks for nothing.'
                  : ''}
              </p>

              <div className="mt-5 sm:mt-6 sm:grid sm:grid-flow-row-dense sm:grid-cols-2 sm:gap-3">
                <button
                  type="button"
                  disabled={!reviewComment}
                  title={!reviewComment ? 'Mark at least one item, or write a comment.' : undefined}
                  className={`inline-flex w-full justify-center rounded-md px-3 py-2 text-sm font-semibold shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 sm:col-start-2
                    ${reviewComment
                      ? 'bg-blue-600 text-white hover:bg-blue-500'
                      : 'bg-gray-100 text-gray-400 cursor-not-allowed'}`}
                  onClick={handleSubmit}
                >
                  Generate Review
                </button>
                <button
                  type="button"
                  className="mt-3 inline-flex w-full justify-center rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50 sm:col-start-1 sm:mt-0"
                  onClick={onClose}
                >
                  Cancel
                </button>
              </div>
            </Dialog.Panel>
          </div>
        </div>
      </Dialog>
    </Transition.Root>
  );
};

export default ReviewWriter;
