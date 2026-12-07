import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Popover, Typography } from '@mui/material';
import { Label } from '../../store/annotationStore';
import { FLOAT_EASE_OUT, floatingPanelSx, reducedMotionSx } from './floatingPanelStyles';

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
  /** The one being annotated. */
  activeLabel: Label;
}

const LabelChip: React.FC<LabelChipProps> = ({ labels, activeLabel }) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  const toggle = useCallback(() => setOpen((v) => !v), []);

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
        aria-label={`Label ${activeLabel.name}. Press g to see what to annotate.`}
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

        {others.length > 0 && (
          <Box sx={{ mt: 1.75, pt: 1.25, borderTop: '1px solid rgba(15,23,42,0.08)' }}>
            <Typography sx={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: 'text.secondary', mb: 0.75 }}>
              OTHER LABELS HERE
            </Typography>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
              {others.map((label) => (
                <Box
                  key={label.id}
                  component="li"
                  sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 12.5, color: 'text.secondary' }}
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
            <Typography sx={{ fontSize: 11.5, lineHeight: 1.45, color: 'text.secondary', mt: 1 }}>
              One image holds one label for now. To annotate another, go back to the dataset and open it with that
              label.
            </Typography>
          </Box>
        )}
      </Popover>
    </>
  );
};

export default LabelChip;
