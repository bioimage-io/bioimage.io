import React from 'react';
import { Box, ButtonBase } from '@mui/material';
import SaveIcon from '@mui/icons-material/Save';
import { BOX_WIDTH } from './FloatingBox';
import { floatingPanelSx, reducedMotionSx } from './floatingPanelStyles';

/** The one action that is never hidden: the same place, size and colour in every state, in a box of its own. */
const SaveButton: React.FC<{ onSave: () => void; isSaving: boolean; disabled?: boolean }> = ({ onSave, isSaving, disabled = false }) => (
  <Box sx={{ ...floatingPanelSx, width: BOX_WIDTH, p: 1, pointerEvents: 'auto' }}>
    <ButtonBase
      onClick={onSave}
      disabled={isSaving || disabled}
      data-tool="save"
      aria-busy={isSaving}
      sx={{
        width: '100%',
        height: 44,
        borderRadius: 2,
        flexShrink: 0,
        gap: 1,
        fontSize: 14,
        fontWeight: 700,
        bgcolor: 'success.main',
        color: 'success.contrastText',
        touchAction: 'manipulation',
        transition: 'transform 140ms cubic-bezier(0.23, 1, 0.32, 1), background-color 140ms ease',
        '&:hover': { bgcolor: 'success.dark' },
        '&:active': { transform: 'scale(0.98)' },
        '&:focus-visible': { outline: '3px solid #ffffff', outlineOffset: -5 },
        opacity: disabled ? 0.45 : 1,
        ...reducedMotionSx,
      }}
    >
      <SaveIcon fontSize="small" />
      {isSaving ? 'Saving…' : 'Save Annotation'}
    </ButtonBase>
  </Box>
);

export default SaveButton;
