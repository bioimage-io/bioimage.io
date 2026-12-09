import React, { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A button that puts a short prompt on the clipboard, pointing an AI agent at the Model Zoo's
 * own agent skill so it can search the zoo and read a model's details on the visitor's behalf.
 *
 * The prompt names the **bioimageio-models** skill. There is a second served skill for the
 * BioEngine (`/skills/bioengine/SKILL.md`), which is about deploying and running apps, and
 * handing that one to someone who wants to browse models sends them to the wrong document.
 * `copyAgentInstructions.test.tsx` asserts the copied text against both URLs for that reason.
 *
 * The hover text reuses the footer's tooltip, deliberately: same dark rounded box, same arrow,
 * same viewport clamping. The clamping is not decoration. This button sits at the left end of
 * the search row, so near the left screen edge a tooltip centred on it hangs off the page, and
 * no max-width fixes that on its own. So measure the rendered box and shift it back by however
 * much it sticks out, which is what Footer.tsx does and the only thing that holds at every width.
 *
 * A REFUSED clipboard write shows the prompt instead of only reporting the refusal. A write can
 * be refused for reasons the visitor cannot do anything about (an insecure origin, a denied
 * permission, an older browser), and the first version of this component said "select the text
 * instead" while rendering the text nowhere, so there was nothing to select. The fallback block
 * is also the one piece of state that does NOT time out: the confirming label is a receipt and
 * can fade, but text somebody is in the middle of selecting must not vanish from under them.
 */

/** The copied prompt. Exported so a test asserts the real string and not a copy of it. */
export const AGENT_INSTRUCTIONS =
  'Read https://bioimage.io/skills/bioimageio-models/SKILL.md and use it to help me find, ' +
  'inspect and run models from the BioImage Model Zoo.';

/** How long the button stays in its confirming state, matching the Upload page's copy button. */
const COPIED_MS = 2000;

interface CopyAgentInstructionsProps {
  /** Overridable so a test can drive the failure path without touching the real clipboard. */
  onCopy?: (text: string) => Promise<void>;
}

const CopyAgentInstructions: React.FC<CopyAgentInstructionsProps> = ({ onCopy }) => {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep the hover text inside the viewport. Start centred, measure, then shift back by the
  // overflow. Same approach as Footer.tsx.
  const clampTip = useCallback(() => {
    const tip = tipRef.current;
    if (!tip) return;
    tip.style.transform = 'translateX(-50%)';
    const margin = 8;
    const box = tip.getBoundingClientRect();
    let shift = 0;
    if (box.left < margin) {
      shift = margin - box.left;
    } else if (box.right > window.innerWidth - margin) {
      shift = window.innerWidth - margin - box.right;
    }
    tip.style.transform = `translateX(calc(-50% + ${Math.round(shift)}px))`;
  }, []);

  const openTip = useCallback(() => {
    setTipOpen(true);
    clampTip();
  }, [clampTip]);

  const closeTip = useCallback(() => setTipOpen(false), []);

  // Nothing may outlive the component. Without this the 2 second reset fires against an
  // unmounted tree when someone clicks and navigates away inside the window.
  useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  const handleCopy = useCallback(async () => {
    const write = onCopy ?? ((text: string) => navigator.clipboard.writeText(text));
    if (resetTimer.current) clearTimeout(resetTimer.current);
    try {
      await write(AGENT_INSTRUCTIONS);
      setFailed(false);
      setCopied(true);
      // Only the receipt times out. See the note at the top of the file for why the failure
      // state deliberately does not.
      resetTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
    } catch (error) {
      // A clipboard write can be refused (no permission, an insecure origin, an older browser).
      // Saying nothing would leave someone pasting whatever they had before and wondering why
      // their agent is doing something else entirely.
      console.error('Could not copy the agent instructions:', error);
      setCopied(false);
      setFailed(true);
    }
  }, [onCopy]);

  // Every sentence a visitor READS below is written as JSX text rather than pulled from a
  // constant. That is not a style choice. `npm run check-ui-text` is what stops an em dash, an en
  // dash or a stray semicolon reaching the page, and it reads JSX text only: measured on this very
  // file, an em dash planted in a module-level string constant that the JSX renders passed the
  // gate with an unchanged count, and the same dash written inline failed it by name and line.
  //
  // The ONE exception is `{AGENT_INSTRUCTIONS}` in the fallback block, which is the prompt itself
  // and therefore has to be the same string the clipboard gets. The gate cannot see it, so it is
  // checked by the test that asserts the rendered fallback equals the exported constant, and the
  // constant is a sentence plus a URL with no punctuation the gate would object to.
  return (
    <div className="relative">
      {/* The hover and focus handlers cover the button and its hover text only. The fallback
          block below is a sibling of this, so reading or selecting the prompt does not also
          raise the hover text over the page. */}
      <div
        className="relative"
        onMouseEnter={openTip}
        onMouseLeave={closeTip}
        onFocus={openTip}
        onBlur={closeTip}
      >
        <button
          type="button"
          data-testid="copy-agent-instructions"
          onClick={handleCopy}
          aria-describedby="copy-agent-instructions-tip"
          /* Borrowed from SearchBar's input, not invented: same h-12, same rounded-lg, same
             bg-white/80, same border-gray-200/70, same hover:border-blue-200/60 and shadow
             step, same transition duration. It is meant to read as a quiet sibling of the
             search box rather than as a call to action, so nothing here is blue. */
          className="w-full sm:w-auto h-12 inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-gray-200/70 bg-white/80 px-4 text-sm font-medium text-gray-700 shadow-sm backdrop-blur-sm transition-all duration-300 hover:border-blue-200/60 hover:bg-white/90 hover:shadow-md active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/50"
        >
          {copied ? (
            <svg className="h-4 w-4 shrink-0 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          ) : (
            <svg className="h-4 w-4 shrink-0 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 2h8a2 2 0 012 2v8a2 2 0 01-2 2h-8a2 2 0 01-2-2v-8a2 2 0 012-2z"
              />
            </svg>
          )}
          {/* Two labels, not three. A refused write is reported by the block below instead,
              which carries both the explanation and the prompt itself. The first version put
              "Could not copy, select the text instead" in here, and because the button is
              `w-auto whitespace-nowrap` that label is wider than the default one, so the button
              grew and shoved the search box along with it. Measured at 1440: the search box and
              the tag filter both moved. An error state is the worst moment to rearrange the row
              somebody is looking at. */}
          <span>
            {copied ? (
              <>Copied</>
            ) : (
              <>AI instructions</>
            )}
          </span>
        </button>
        <div
          ref={tipRef}
          id="copy-agent-instructions-tip"
          role="tooltip"
          style={{ transform: 'translateX(-50%)' }}
          className={`${tipOpen ? 'opacity-100' : 'opacity-0'} transition-opacity pointer-events-none absolute bottom-full left-1/2 mb-3 px-4 py-3 bg-gray-900/90 backdrop-blur-sm text-white text-xs rounded-xl shadow-xl w-max max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal text-left leading-snug z-20 border border-gray-700/50`}
        >
          <span data-tip-text>
            Copy and paste into ChatGPT, Claude, Gemini or your AI agent to explore the Model Zoo.
          </span>
          <div className="absolute top-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-t-gray-900/90" />
        </div>
      </div>
      {/* IN FLOW on a narrow screen, an OVERLAY from `lg` up, and that split is the whole point.
          (This sentence used to say `sm` while the code said `lg`. The code was right; the
          comment was still describing a first attempt.)

          From `lg` up the button sits beside the search box, so a block in normal flow would
          push the row around at the worst possible moment; it is an overlay there and it covers
          the cards below, which is what an overlay does.

          Below `lg` the row has already stacked, and `absolute top-full` then lands exactly on
          top of the search box. Measured at 390: the block was {top 450, bottom 570} against a
          search input at {top 450, bottom 498}, and `elementFromPoint` at the input's centre
          returned the BLOCK, so a tap meant for search hit the prompt instead. Phones are also
          where a clipboard refusal is most likely. In flow it pushes the search box down
          instead, which is correct for a column.

          The breakpoint here has to be the SAME ONE the search row uses, and `lg` is it. A first
          attempt used `sm`, which fixed 390 and left 768 broken in exactly the same way: at 768
          the button already stacks above the search box, so `sm:absolute top-full` put the block
          back on top of it, and the hit test reported `the fallback block` again. Two breakpoints
          for one relationship is the bug; there is only one layout question here, which is
          whether the button is beside the search box or above it.

          It is dismissable either way. It deliberately does not time out, so without a close
          control the only ways out were a later successful copy or leaving the page.

          `select-all` makes one click take the whole prompt rather than a word of it. */}
      {failed && (
        <div
          data-testid="copy-agent-instructions-fallback"
          /* An ordinary panel, not a warning. It was amber, and amber says "something went
             wrong that you should worry about". Nothing here is at risk: the prompt is on the
             page and can be selected, so this is information. White surface, black text, the
             same rounded-lg and border-gray-200 as the search box and the button it hangs
             under, so it reads as a dropdown belonging to them. */
          className="relative mt-2 w-full lg:absolute lg:top-full lg:left-0 lg:z-30 lg:w-max lg:max-w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-gray-200 bg-white px-3 py-2 pr-9 text-left shadow-lg"
        >
          <button
            type="button"
            data-testid="copy-agent-instructions-fallback-close"
            onClick={() => setFailed(false)}
            aria-label="Hide the prompt"
            className="absolute right-1 top-1 h-7 w-7 inline-flex items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/50"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          {/* One sentence. It used to carry "Here is the prompt, ready to select and copy by
              hand", which tells somebody looking at a block of selectable text what a block of
              selectable text is for. */}
          <p className="text-xs font-bold text-gray-900">
            Your browser would not let the page write to the clipboard.
          </p>
          <code className="mt-1 block select-all break-words font-mono text-xs leading-snug text-gray-900">
            {AGENT_INSTRUCTIONS}
          </code>
        </div>
      )}
    </div>
  );
};

export default CopyAgentInstructions;
