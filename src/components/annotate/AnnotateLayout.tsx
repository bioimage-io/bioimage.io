import React, { useEffect, useRef } from 'react';
import { Box } from '@mui/material';
import { PanelBoxId, usePanelExpansion } from './hooks/usePanelExpansion';
import { useResponsiveLayout } from './hooks/useResponsiveLayout';

/** Between two boxes, and between a box and the edge of the page. */
const GAP = '12px';

interface AnnotateLayoutProps {
  tools: React.ReactNode;
  labels: React.ReactNode;
  actions: React.ReactNode;
  info: React.ReactNode;
  save: React.ReactNode;
}

const Slot: React.FC<{ name: string; sx?: object; children: React.ReactNode }> = ({ name, sx, children }) => (
  <Box data-box={name} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, maxHeight: '100%', flex: '0 1 auto', ...sx }}>
    {children}
  </Box>
);

/**
 * The places of the four boxes and the Save button: tools and labels on the
 * left, actions, image information and Save on the right.
 *
 * Every box is an item of a flex column, so two of them cannot lie on each
 * other whatever they hold. When a side is too low for its boxes they get
 * smaller and scroll inside. Save never gets smaller.
 */
const AnnotateLayout: React.FC<AnnotateLayoutProps> = ({ tools, labels, actions, info, save }) => {
  const { isStacked, isLow, isTight } = useResponsiveLayout();
  const { open, closeAll, reopenStored } = usePanelExpansion();
  const wasTight = useRef(false);

  // Several boxes can be open from a time when the page was larger.
  useEffect(() => {
    if (isTight) closeAll();
    else if (wasTight.current) reopenStored();
    wasTight.current = isTight;
  }, [isTight, closeAll, reopenStored]);

  const column = { display: 'flex', flexDirection: 'column', gap: GAP, minHeight: 0 } as const;
  const root = {
    position: 'absolute',
    top: `calc(var(--annotate-header-h, 0px) + ${GAP})`,
    left: GAP,
    right: GAP,
    bottom: GAP,
    zIndex: 1000,
    display: 'flex',
    justifyContent: 'space-between',
    gap: GAP,
    // The image between the boxes stays usable. Each box takes its own clicks.
    pointerEvents: 'none',
  } as const;

  if (isStacked) {
    // A closed box is one row of icons. Only an open one can give way, and so
    // can only the half of the page that holds one. Otherwise what a half holds
    // would stick out of it, over the other half or off the page.
    const shrink = (...boxes: PanelBoxId[]) => ({ flexShrink: boxes.some((box) => open[box]) ? 1 : 0 });
    return (
      <Box sx={{ ...root, flexDirection: 'column' }} data-testid="annotate-boxes" data-layout="stacked">
        <Box sx={{ ...column, ...shrink('tools', 'labels') }} data-testid="annotate-boxes-top">
          <Slot name="tools" sx={shrink('tools')}>{tools}</Slot>
          <Slot name="labels" sx={shrink('labels')}>{labels}</Slot>
        </Box>
        <Box sx={{ ...column, ...shrink('actions') }} data-testid="annotate-boxes-bottom">
          <Slot name="actions" sx={shrink('actions')}>{actions}</Slot>
          {/* Closed, the information stands beside Save. Open, above it. */}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: GAP, flexShrink: 0 }}>
            <Slot name="info">{info}</Slot>
            <Box data-box="save" sx={{ ml: 'auto' }}>{save}</Box>
          </Box>
        </Box>
      </Box>
    );
  }

  return (
    <Box sx={{ ...root, flexDirection: 'row' }} data-testid="annotate-boxes" data-layout={isLow ? 'low' : 'corners'}>
      <Box sx={{ ...column, alignItems: 'flex-start', ...(isLow ? { flexDirection: 'row' } : { justifyContent: 'space-between' }) }}>
        <Slot name="tools">{tools}</Slot>
        {/* The tools give way first: there are more of them, and the labels
            are what one compares with while drawing. */}
        <Slot name="labels" sx={isLow ? undefined : { flexShrink: 0, maxHeight: '45%' }}>{labels}</Slot>
      </Box>
      <Box sx={{ ...column, alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <Slot name="actions">{actions}</Slot>
        <Box sx={{ ...column, alignItems: 'flex-end', flexShrink: 0 }}>
          <Slot name="info">{info}</Slot>
          <Box data-box="save">{save}</Box>
        </Box>
      </Box>
    </Box>
  );
};

export default AnnotateLayout;
