import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Popover, Typography } from '@mui/material';
import { Label } from '../../store/annotationStore';
import { FLOAT_EASE_OUT, floatingPanelSx, reducedMotionSx } from './floatingPanelStyles';
import type { LabelExamplesState } from './hooks/useLabelExamples';

/**
 * The label this session is annotating, and what to annotate for it.
 *
 * Replaces the free-text pill that used to print the raw `?label=` value in a
 * fixed purple. The pill said the right NAME, because it read the query
 * parameter directly, while everything the user drew was stamped with a
 * hardcoded `cell` in a hardcoded blue, because the store's label state was a
 * demo default nothing replaced. The chip and the drawing now read the same
 * label.
 *
 * The guide is the label's description, which the broker has carried on
 * `label_<name>/metadata.json` all along and which nothing displayed. It is
 * shown ON DEMAND, never as permanent prose, because it is reference material
 * a person wants once and not a banner they have to read past on every image.
 */

export interface LabelChipProps {
  /** Every label of the dataset, for the "other labels" list. */
  labels: Label[];
  /** Not every label is known yet, so none can be chosen. */
  loading?: boolean;
  /** The one being annotated. */
  activeLabel: Label;
  /**
   * Switch the label being annotated. Annotation is per image, so one image is
   * annotated for several labels in one session by switching here.
   */
  onSelectLabel?: (labelId: string) => void;
  /** Labels marked "none in this image" for the current image. */
  markedEmpty?: ReadonlySet<string>;
  /** Mark (or unmark) the active label as having none in this image. */
  onToggleNone?: () => void;
  /** Whether the active label has masks on this image (then it cannot be "none"). */
  activeHasMasks?: boolean;
  /** Examples of the active label, marked by the dataset owner. */
  examples?: LabelExamplesState;
}

const LabelChip: React.FC<LabelChipProps> = ({
  labels,
  loading = false,
  activeLabel,
  onSelectLabel,
  markedEmpty,
  onToggleNone,
  activeHasMasks = false,
  examples,
}) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  const toggle = useCallback(() => setOpen((v) => !v), []);

  /**
   * A switch closes the panel, so the next click lands on the image rather
   * than on the panel's backdrop. If the new label has examples, the panel
   * opens again once they have arrived: that is when an annotator needs to see
   * what the label looks like. A label without examples leaves it closed.
   */
  const awaitingExamplesFor = useRef<string | null>(null);
  const switchTo = (id: string) => {
    onSelectLabel?.(id);
    setOpen(false);
    awaitingExamplesFor.current = id;
  };
  useEffect(() => {
    if (awaitingExamplesFor.current !== activeLabel.id) return;
    if (!examples || examples.status === 'idle' || examples.status === 'loading') return;
    // Right after a switch this can still be the previous label's answer.
    if (examples.label !== undefined && examples.label !== activeLabel.id) return;
    awaitingExamplesFor.current = null;
    if (examples.status === 'ready' && examples.examples.length > 0) setOpen(true);
  }, [examples, activeLabel.id]);

  // `g` opens and closes it. Guarded exactly like the tool shortcuts in
  // useDrawInteraction: not while typing, and not with a modifier held, so it
  // cannot steal a browser or OS chord.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'g') return;
      // Holding the key down would otherwise toggle the panel on every
      // auto-repeat, which looks like flickering rather than a shortcut.
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.target as HTMLElement)?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      toggle();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [toggle]);

  const others = labels.filter((l) => l.id !== activeLabel.id);
  const guide = (activeLabel.guide ?? '').trim();

  /**
   * Four outcomes, because an empty guide does not say which one it is.
   *
   * Claiming "nobody has written one" when the read FAILED tells the user
   * something untrue, and that failure is the expected path for some people
   * rather than an edge case: the guide comes straight off the artifact
   * manager, and a screening-link holder on a non-public dataset has no read
   * access to the artifact. A review caught that one.
   *
   * Claiming it "could not be loaded" while it is still LOADING is equally
   * untrue, and a live run caught that one: the panel can be opened in the
   * moment between first paint and discovery answering.
   */
  const guideBody = guide
    ? guide
    : activeLabel.guideState === 'loaded'
      ? `No guidance has been written for ${activeLabel.name} yet.`
      : activeLabel.guideState === 'unavailable'
        ? `Guidance for ${activeLabel.name} could not be loaded.`
        : 'Loading guidance...';

  return (
    <>
      <Box
        component="button"
        type="button"
        ref={anchorRef}
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Label ${activeLabel.name}. Press g to see what to annotate${onSelectLabel && !loading ? ' or switch label' : ''}.`}
        data-testid="annotate-label-chip"
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.75,
          px: 1,
          py: 0.25,
          borderRadius: 999,
          border: '1px solid',
          borderColor: 'rgba(15,23,42,0.18)',
          bgcolor: '#ffffff',
          cursor: 'pointer',
          font: 'inherit',
          fontSize: 12,
          fontWeight: 600,
          letterSpacing: '0.02em',
          color: 'rgba(15,23,42,0.85)',
          minWidth: 0,
          maxWidth: { xs: 140, sm: 'none' },
          transition: `transform 140ms ${FLOAT_EASE_OUT}, border-color 140ms ease`,
          '&:hover': { borderColor: 'rgba(15,23,42,0.35)' },
          '&:active': { transform: 'scale(0.97)' },
          ...reducedMotionSx,
        }}
      >
        <Box
          aria-hidden="true"
          sx={{
            width: 10,
            height: 10,
            borderRadius: '50%',
            bgcolor: activeLabel.color,
            flexShrink: 0,
          }}
        />
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {activeLabel.name}
        </Box>
        {onSelectLabel && !loading && labels.length > 1 && (
          <Box component="span" aria-hidden="true" sx={{ fontSize: 9, color: 'rgba(15,23,42,0.5)', ml: -0.25 }}>
            ▼
          </Box>
        )}
      </Box>

      <Popover
        open={open}
        anchorEl={anchorRef.current}
        onClose={() => setOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        // Scales out of the chip rather than out of its own centre.
        transformOrigin={{ vertical: 'top', horizontal: 'center' }}
        slotProps={{
          paper: {
            'data-testid': 'annotate-label-guide',
            sx: { ...floatingPanelSx, mt: 1, maxWidth: 320, p: 1.75 },
          } as any,
        }}
      >
        <Typography sx={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: 'text.secondary', mb: 0.5 }}>
          WHAT TO ANNOTATE
        </Typography>
        <Typography sx={{ fontSize: 13, lineHeight: 1.5, color: 'text.primary' }}>
          {guideBody}
        </Typography>

        {/* Examples the dataset owner marked. Left out entirely when there are
            none or they cannot be read: they are a help, not the task. */}
        {examples?.status === 'loading' && (
          <Typography sx={{ mt: 1.25, fontSize: 11.5, color: 'text.secondary' }} data-testid="label-examples-loading">
            Loading examples...
          </Typography>
        )}
        {examples?.status === 'ready' && examples.examples.length > 0 && (
          <Box sx={{ mt: 1.25 }} data-testid="label-examples">
            <Typography sx={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: 'text.secondary', mb: 0.5 }}>
              {examples.examples.length === 1 ? 'EXAMPLE' : 'EXAMPLES'}
            </Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 0.75 }}>
              {examples.examples.map((ex) => (
                <Box
                  key={ex.key}
                  data-testid="label-example"
                  title={ex.stem}
                  sx={{
                    position: 'relative',
                    aspectRatio: '1 / 1',
                    borderRadius: 1,
                    overflow: 'hidden',
                    bgcolor: 'rgba(15,23,42,0.06)',
                  }}
                >
                  {ex.imageUrl && (
                    <Box
                      component="img"
                      src={ex.imageUrl}
                      alt={`Example of ${activeLabel.name} on ${ex.stem}`}
                      sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
                    />
                  )}
                  {ex.maskUrl && (
                    <Box
                      component="img"
                      src={ex.maskUrl}
                      alt=""
                      aria-hidden="true"
                      sx={{
                        position: 'absolute',
                        inset: 0,
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                        imageRendering: 'pixelated',
                      }}
                    />
                  )}
                </Box>
              ))}
            </Box>
          </Box>
        )}

        {onToggleNone && (
          <Box
            component="label"
            sx={{
              mt: 1.25,
              display: 'flex',
              alignItems: 'center',
              gap: 0.75,
              fontSize: 12.5,
              color: activeHasMasks ? 'text.disabled' : 'text.secondary',
              cursor: activeHasMasks ? 'not-allowed' : 'pointer',
            }}
            title={activeHasMasks ? `Remove the ${activeLabel.name} masks first.` : undefined}
          >
            <input
              type="checkbox"
              data-testid="label-none-in-image"
              checked={!!markedEmpty?.has(activeLabel.id)}
              disabled={activeHasMasks}
              onChange={onToggleNone}
            />
            No {activeLabel.name} in this image
          </Box>
        )}

        {loading && onSelectLabel && (
          <Typography sx={{ mt: 1.25, fontSize: 11.5, color: 'text.secondary' }} data-testid="label-chip-loading">
            Loading labels...
          </Typography>
        )}
        {!loading && others.length > 0 && (
          <Box sx={{ mt: 1.75, pt: 1.25, borderTop: '1px solid rgba(15,23,42,0.08)' }}>
            <Typography sx={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: 'text.secondary', mb: 0.75 }}>
              {onSelectLabel ? 'SWITCH TO' : 'OTHER LABELS HERE'}
            </Typography>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
              {others.map((label) => (
                <Box
                  key={label.id}
                  component="li"
                  {...(onSelectLabel
                    ? {
                        role: 'button',
                        tabIndex: 0,
                        'data-testid': `switch-label-${label.id}`,
                        onClick: () => {
                          switchTo(label.id);
                        },
                        onKeyDown: (e: React.KeyboardEvent) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            switchTo(label.id);
                          }
                        },
                      }
                    : {})}
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.75,
                    fontSize: 12.5,
                    color: 'text.secondary',
                    ...(onSelectLabel
                      ? {
                          cursor: 'pointer',
                          borderRadius: 1,
                          px: 0.5,
                          mx: -0.5,
                          py: 0.25,
                          '&:hover, &:focus-visible': { bgcolor: 'rgba(15,23,42,0.06)', color: 'text.primary' },
                        }
                      : {}),
                  }}
                >
                  <Box
                    aria-hidden="true"
                    sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: label.color, flexShrink: 0, opacity: 0.6 }}
                  />
                  <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {label.name}
                  </Box>
                </Box>
              ))}
            </Box>
            {!onSelectLabel && (
              <Typography sx={{ fontSize: 11.5, lineHeight: 1.45, color: 'text.secondary', mt: 1 }}>
                One image holds one label for now. To annotate another, go back to the dataset and open it with that
                label.
              </Typography>
            )}
            {onSelectLabel && (
              <Typography sx={{ fontSize: 11.5, lineHeight: 1.45, color: 'text.secondary', mt: 1 }}>
                Masks of every label stay on the image. Only the selected label is edited, and Save stores each label
                that changed.
              </Typography>
            )}
          </Box>
        )}
      </Popover>
    </>
  );
};

export default LabelChip;
