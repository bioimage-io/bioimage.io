import { useMediaQuery, useTheme } from '@mui/material';

/**
 * How the boxes of the annotate page stand, from the size of the window.
 *
 * - `isStacked`: a portrait page too narrow for a box on each side of the
 *   image. The boxes stand above and below it, as wide as the page.
 * - `isLow`: too low for two boxes on top of each other, so Labels stands to
 *   the right of Annotation tools.
 * - `isTight`: only one box may be open at a time, or they would not fit.
 * - `isCompact`: a phone's width, for the size of what a finger has to hit.
 */
export function useResponsiveLayout() {
  const theme = useTheme();
  const isStacked = useMediaQuery('(orientation: portrait) and (max-width: 899.95px)');
  const isLow = useMediaQuery('(max-height: 519.95px)') && !isStacked;
  const isNarrow = useMediaQuery('(max-width: 759.95px)');
  const isCompact = useMediaQuery(theme.breakpoints.down('sm'));
  return { isStacked, isLow, isTight: isStacked || isNarrow, isCompact };
}
