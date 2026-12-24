import React, { useRef, useState } from 'react';
import { Box, Button, Popover, Typography } from '@mui/material';
import { Label } from '../../store/annotationStore';
import { LABEL_COLOUR_PALETTE, needsOutline } from '../colab/labelColours';
import { floatingPanelSx } from './floatingPanelStyles';
import { LIGHT_MASK_OUTLINE } from './maskStyle';

const outline = (colour: string) => (needsOutline(colour) ? `inset 0 0 0 1.5px ${LIGHT_MASK_OUTLINE}` : 'none');

/**
 * A label's colour, and the way to change it for oneself. It changes what this
 * person sees in this browser. The dataset keeps its own colour.
 */
const LabelColourButton: React.FC<{ label: Label; onChange: (colour: string | null) => void }> = ({ label, onChange }) => {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const own = label.defaultColor !== undefined;
  return (
    <>
      <Box
        component="button"
        type="button"
        ref={anchor}
        onClick={() => setOpen(true)}
        aria-label={`Colour of ${label.name}`}
        aria-haspopup="dialog"
        title="Change colour"
        data-testid={`label-bar-colour-${label.id}`}
        sx={{
          display: 'flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, p: 0, flexShrink: 0,
          border: 0, borderRadius: 1, bgcolor: 'transparent', cursor: 'pointer',
          '&:hover': { bgcolor: 'rgba(15,23,42,0.06)' },
          '&:focus-visible': { outline: '2px solid #7c3aed' },
        }}
      >
        <Box aria-hidden="true" data-testid={`label-bar-swatch-${label.id}`}
          sx={{ width: 14, height: 14, borderRadius: '50%', bgcolor: label.color, boxShadow: outline(label.color) }} />
      </Box>
      <Popover
        open={open}
        // Beside the whole box, so the labels stay in view while choosing.
        anchorEl={() => anchor.current?.closest('[data-box]') ?? anchor.current!}
        onClose={() => setOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': `Colour of ${label.name}`, sx: { ...floatingPanelSx, ml: 1, p: 1.5, width: 188 } } as any }}
      >
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 0.75 }}>
          {LABEL_COLOUR_PALETTE.map((colour) => (
            <Box
              key={colour}
              component="button"
              type="button"
              onClick={() => onChange(colour)}
              aria-label={`Use ${colour}`}
              aria-pressed={colour === label.color}
              sx={{
                height: 30, p: 0, border: 0, borderRadius: 1, cursor: 'pointer', bgcolor: colour, boxShadow: outline(colour),
                outline: colour === label.color ? '2px solid #0f172a' : 'none', outlineOffset: 2,
                '&:focus-visible': { outline: '2px solid #7c3aed', outlineOffset: 2 },
              }}
            />
          ))}
        </Box>
        <Box component="label" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mt: 1.25, fontSize: 12.5, cursor: 'pointer' }}>
          Other colour
          <input type="color" value={label.color} onChange={(e) => onChange(e.target.value)}
            style={{ width: 40, height: 26, padding: 0, border: 0, background: 'none', cursor: 'pointer' }} />
        </Box>
        <Button size="small" fullWidth disabled={!own} onClick={() => onChange(null)} sx={{ mt: 1, textTransform: 'none' }}>
          Reset to default
        </Button>
        <Typography sx={{ mt: 0.5, fontSize: 11, lineHeight: 1.35, color: 'text.secondary' }}>
          Only you see this colour, in this browser.
        </Typography>
      </Popover>
    </>
  );
};

export default LabelColourButton;
