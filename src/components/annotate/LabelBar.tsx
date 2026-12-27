import React from 'react';
import { Box, Typography } from '@mui/material';
import { Label } from '../../store/annotationStore';
import { FloatingBox, StripButton } from './FloatingBox';
import LabelColourButton from './LabelColourButton';
import { needsOutline } from '../colab/labelColours';
import { LIGHT_MASK_OUTLINE } from './maskStyle';
import { usePanelExpansion } from './hooks/usePanelExpansion';
import type { LabelExamplesState } from './hooks/useLabelExamples';

/**
 * Every label of the dataset, on the image at once.
 *
 * One row per label: its colour, which the user can change, its number key, its
 * name and an eye that hides its masks. Pressing a row (or its number key) makes it the label being
 * drawn. Below the rows, one opacity slider for every mask, and the active
 * label's guide: its description and the examples the dataset owner marked,
 * kept in view while drawing because an annotator decides by comparing.
 */
export interface LabelBarProps {
  labels: Label[];
  /** The order may still change: no numbers, and no label can be chosen. */
  loading?: boolean;
  /** The dataset's own order could not be read. */
  orderUnknown?: boolean;
  activeLabel: Label;
  onSelectLabel: (labelId: string) => void;
  hiddenLabels: readonly string[];
  onToggleHidden: (labelId: string) => void;
  opacity: number;
  onOpacityChange: (opacity: number) => void;
  examples?: LabelExamplesState;
  /** A colour of the user's own, or null for the default. */
  onColourChange: (labelId: string, colour: string | null) => void;
  /** Labels marked "none in this image" for the image on screen. */
  markedEmpty?: ReadonlySet<string>;
  /** Mark (or unmark) the active label as having none in this image. */
  onToggleNone?: () => void;
  /** Whether the active label has masks on this image (then it cannot be "none"). */
  activeHasMasks?: boolean;
  disabled?: boolean;
}

const swatchSx = (color: string) => ({
  width: 16,
  height: 16,
  borderRadius: '50%',
  bgcolor: color,
  flexShrink: 0,
  boxShadow: needsOutline(color) ? `inset 0 0 0 1.5px ${LIGHT_MASK_OUTLINE}` : 'none',
});

const EyeIcon: React.FC<{ open: boolean }> = ({ open }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
    {!open && <path d="M3 3l18 18" />}
  </svg>
);

const LabelBar: React.FC<LabelBarProps> = ({
  labels,
  loading = false,
  orderUnknown = false,
  activeLabel,
  onSelectLabel,
  hiddenLabels,
  onToggleHidden,
  opacity,
  onOpacityChange,
  examples,
  onColourChange,
  markedEmpty,
  onToggleNone,
  activeHasMasks = false,
  disabled = false,
}) => {
  const helpTexts = usePanelExpansion((s) => s.helpTexts);
  // The owner's short description of the active label, from the label itself
  // (`guide`), so it follows every switch, by row or by number key. Nothing is
  // shown when there is none, or while it has not been read.
  const description = helpTexts
    ? activeLabel.guide?.trim() || (activeLabel.guideState === 'unavailable' ? 'The description could not be loaded.' : '')
    : '';
  const exampleViews =
    examples?.status === 'ready' && (examples.label === undefined || examples.label === activeLabel.id)
      ? examples.examples.slice(0, 3)
      : [];

  return (
    <FloatingBox
      box="labels"
      title="Labels"
      noun="labels"
      side="left"
      role="group"
      aria-label="Labels"
      data-testid="label-bar"
      disabled={disabled}
      strip={labels.map((label, i) => (
        <StripButton
          key={label.id}
          name={label.name}
          disabled={loading}
          tooltip={i < 8 && !loading ? `${label.name} (${i + 1})` : label.name}
          side="left"
          pressed={label.id === activeLabel.id}
          onClick={() => onSelectLabel(label.id)}
          icon={<Box sx={swatchSx(label.color)} />}
          sx={label.id === activeLabel.id ? { bgcolor: 'rgba(15,23,42,0.1)' } : undefined}
        />
      ))}
    >
      {labels.map((label, i) => {
        const active = label.id === activeLabel.id;
        const hidden = !active && hiddenLabels.includes(label.id);
        return (
          <Box key={label.id} sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
            <LabelColourButton
              label={label}
              chosen={label.defaultColor !== undefined}
              note="Only you see this colour, in this browser."
              onChange={(colour) => onColourChange(label.id, colour)}
            />
            <Box
              component="button"
              type="button"
              onClick={() => onSelectLabel(label.id)}
              disabled={loading}
              aria-pressed={active}
              aria-keyshortcuts={i < 8 && !loading ? String(i + 1) : undefined}
              data-testid={`label-bar-row-${label.id}`}
              sx={{
                flex: 1,
                minWidth: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                px: 1,
                py: 0.75,
                border: 0,
                borderRadius: 1.5,
                color: 'inherit',
                cursor: loading ? 'default' : 'pointer',
                textAlign: 'left',
                font: 'inherit',
                bgcolor: active ? 'rgba(15,23,42,0.08)' : 'transparent',
                opacity: hidden ? 0.45 : 1,
                transition: 'background-color 120ms ease-out, transform 120ms ease-out',
                '&:hover:not(:disabled)': { bgcolor: active ? 'rgba(15,23,42,0.1)' : 'rgba(15,23,42,0.04)' },
                '&:active:not(:disabled)': { transform: 'scale(0.98)' },
                '&:focus-visible': { outline: '2px solid #7c3aed', outlineOffset: 1 },
              }}
            >
              {i < 8 && !loading && (
                <Box
                  component="kbd"
                  sx={{
                    fontFamily: 'inherit',
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: 'text.secondary',
                    minWidth: 16,
                    height: 16,
                    lineHeight: '16px',
                    textAlign: 'center',
                    borderRadius: 0.75,
                    border: '1px solid rgba(15,23,42,0.15)',
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </Box>
              )}
              <Typography
                component="span"
                title={label.guide?.trim() ? `${label.name}: ${label.guide.trim()}` : label.name}
                sx={{
                  fontSize: 13,
                  fontWeight: active ? 600 : 500,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {label.name}
              </Typography>
            </Box>
            <Box
              component="button"
              type="button"
              onClick={() => onToggleHidden(label.id)}
              disabled={active}
              aria-pressed={hidden}
              aria-label={hidden ? `Show ${label.name}` : `Hide ${label.name}`}
              title={active ? 'The label being drawn is always shown' : undefined}
              data-testid={`label-bar-eye-${label.id}`}
              sx={{
                display: 'flex',
                p: 0.5,
                border: 0,
                borderRadius: 1,
                bgcolor: 'transparent',
                color: hidden ? 'text.disabled' : 'text.secondary',
                cursor: active ? 'default' : 'pointer',
                opacity: active ? 0.3 : 1,
                '&:hover:not(:disabled)': { bgcolor: 'rgba(15,23,42,0.06)' },
                '&:focus-visible': { outline: '2px solid #7c3aed' },
              }}
            >
              <EyeIcon open={!hidden} />
            </Box>
          </Box>
        );
      })}

      {(loading || (orderUnknown && labels.length > 1)) && (
        <Typography role="status" data-testid="label-bar-note" sx={{ px: 1, pt: 0.5, fontSize: 11.5, lineHeight: 1.4, color: 'text.secondary' }}>
          {loading
            ? 'Loading labels...'
            : 'The order of the labels could not be read, so it may differ from the dataset page. Reload the page to try again.'}
        </Typography>
      )}

      <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, pt: 1, pb: 0.5 }}>
        <Typography component="span" sx={{ fontSize: 11.5, color: 'text.secondary', flexShrink: 0 }}>
          Opacity
        </Typography>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={Math.round(opacity * 100)}
          onChange={(e) => onOpacityChange(Number(e.target.value) / 100)}
          aria-label="Mask opacity"
          data-testid="label-bar-opacity"
          style={{ flex: 1, minWidth: 0, accentColor: '#7c3aed' }}
        />
      </Box>

      {onToggleNone && (
        <Box
          component="label"
          title={activeHasMasks ? `Remove the ${activeLabel.name} masks first.` : undefined}
          sx={{
            display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.5, fontSize: 11.5, lineHeight: 1.3,
            color: activeHasMasks ? 'text.disabled' : 'text.secondary', cursor: activeHasMasks ? 'not-allowed' : 'pointer',
          }}
        >
          <input
            type="checkbox"
            data-testid="label-none-in-image"
            checked={!!markedEmpty?.has(activeLabel.id)}
            disabled={activeHasMasks}
            onChange={onToggleNone}
            style={{ accentColor: '#7c3aed', margin: 0, flexShrink: 0 }}
          />
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>No {activeLabel.name} in this image</span>
        </Box>
      )}

      {(description || exampleViews.length > 0) && (
        <Box sx={{ borderTop: '1px solid rgba(15,23,42,0.08)', mt: 0.5, pt: 1, px: 1 }} data-testid="label-guide">
          {description && (
            <Typography sx={{ fontSize: 12, lineHeight: 1.4, color: 'text.secondary' }} data-testid="label-guide-description">
              {description}
            </Typography>
          )}
          {exampleViews.length > 0 && (
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 0.5, mt: description ? 0.75 : 0 }}>
              {exampleViews.map((ex) => (
                <Box
                  key={ex.key}
                  data-testid="label-guide-example"
                  title={ex.loading ? 'Loading this example' : ex.stem}
                  className={ex.loading ? 'animate-pulse motion-reduce:animate-none' : undefined}
                  sx={{ position: 'relative', aspectRatio: '1 / 1', borderRadius: 1, overflow: 'hidden', bgcolor: ex.loading ? 'rgba(15,23,42,0.14)' : 'rgba(15,23,42,0.06)' }}
                >
                  {ex.imageUrl && (
                    <Box
                      component="img"
                      src={ex.imageUrl}
                      alt={`Example of ${activeLabel.name}`}
                      sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  )}
                  {ex.maskUrl && (
                    <Box
                      component="img"
                      src={ex.maskUrl}
                      alt=""
                      sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  )}
                </Box>
              ))}
            </Box>
          )}
        </Box>
      )}
    </FloatingBox>
  );
};

export default LabelBar;
