import React, { useRef, useState } from 'react';
import { Box, Button, Popover, Typography } from '@mui/material';
import { Label } from '../../store/annotationStore';
import { LABEL_COLOUR_PALETTE, needsOutline } from '../colab/labelColours';
import { floatingPanelSx } from './floatingPanelStyles';
import { LIGHT_MASK_OUTLINE } from './maskStyle';

const outline = (colour: string) => (needsOutline(colour) ? `inset 0 0 0 1.5px ${LIGHT_MASK_OUTLINE}` : 'none');

interface LabelColourButtonProps {
  label: Pick<Label, 'id' | 'name' | 'color'>;
  /** Whether the colour was chosen, so that there is a default to go back to. */
  chosen: boolean;
  /** Who sees the change. */
  note: string;
  onChange: (colour: string | null) => void;
  /** Once, when the choosing is over. */
  onClose?: () => void;
}

/** A label's colour, and the way to change it. */
const LabelColourButton: React.FC<LabelColourButtonProps> = ({ label, chosen, note, onChange, onClose }) => {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    onClose?.();
  };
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
        onClose={close}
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
        {/* Not `disabled`: a browser sends no key presses from a disabled button
            that has the focus, so Escape would do nothing after a reset. */}
        <Button
          size="small"
          fullWidth
          aria-disabled={!chosen}
          onClick={() => { if (chosen) onChange(null); }}
          sx={{ mt: 1, textTransform: 'none', ...(chosen ? {} : { color: 'text.disabled', cursor: 'default', '&:hover': { bgcolor: 'transparent' } }) }}
        >
          Reset to default
        </Button>
        <Typography sx={{ mt: 0.5, fontSize: 11, lineHeight: 1.35, color: 'text.secondary' }}>
          {note}
        </Typography>
      </Popover>
    </>
  );
};

export default LabelColourButton;
