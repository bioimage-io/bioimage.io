import React from 'react';
import { Box, IconButton, Typography } from '@mui/material';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import NearMeIcon from '@mui/icons-material/NearMe';
import ContentCutIcon from '@mui/icons-material/ContentCut';
import AutoFixOffIcon from '@mui/icons-material/AutoFixOff';
import BrushIcon from '@mui/icons-material/Brush';
import ImagesearchRollerIcon from '@mui/icons-material/ImagesearchRoller';
import PolylineIcon from '@mui/icons-material/Polyline';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import HighlightAltIcon from '@mui/icons-material/HighlightAlt';
import RemoveIcon from '@mui/icons-material/Remove';
import AddIcon from '@mui/icons-material/Add';
import {
  useAnnotationStore,
  AnnotationTool,
  MIN_BRUSH_RADIUS,
  MAX_BRUSH_RADIUS,
} from '../../store/annotationStore';
import { BoxItem, ItemBox } from './FloatingBox';
import { floatingBtnSx } from './floatingPanelStyles';

export interface ToolBarProps {
  onOpenCellposeConfig: () => void;
  /** Opens the Interactive Segmentation model-selection dialog. Clicking the
   *  tool button always opens this dialog, ready or not (round 34b: no
   *  separate configure affordance). The keyboard shortcut (B) still
   *  activates the tool directly when it's ready and only falls back to the
   *  dialog when it isn't. */
  onOpenSamBoxConfig: () => void;
  /** True while the Full Image Segmentation dialog is open, used to mark
   *  the AI pair "active" the same way a selected tool is. */
  cellposeConfigOpen?: boolean;
  cellposeAvailable?: boolean;
  microSamAvailable?: boolean;
  /** True once the μSAM embedding + ONNX decoder are both warmed up and the
   * AI Box tool will actually respond to a drawn box, not just "reachable". */
  aiBoxReady?: boolean;
  isRunningCellpose: boolean;
  /** True while the page has no viewable session (access denied or login
   * required, colab-rework-plan.md §19 item 10): dims the whole panel and
   * blocks interaction so it reads as non-interactive rather than just
   * being covered up. */
  disabled?: boolean;
  /** Routes the Expand-Mask tool button through the selection-aware merge
   *  handler (merges 2+ selected masks instead of switching tools) so the
   *  button matches the "A" shortcut's behavior. Falls back to the normal
   *  setActiveTool switch when not provided. */
  onExpanderClick?: () => void;
}

/** The brush size, right below Draw Mask while its brush is on. */
const BrushSize: React.FC = () => {
  const brushRadius = useAnnotationStore((s) => s.brushRadius);
  const increaseBrushRadius = useAnnotationStore((s) => s.increaseBrushRadius);
  const decreaseBrushRadius = useAnnotationStore((s) => s.decreaseBrushRadius);
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 1, py: 0.4, ml: 4.5 }}>
      <IconButton size="small" onClick={() => decreaseBrushRadius()} disabled={brushRadius <= MIN_BRUSH_RADIUS}
        aria-label="Decrease brush radius" sx={{ ...floatingBtnSx(), width: 26, height: 26 }}>
        <RemoveIcon sx={{ fontSize: 14 }} />
      </IconButton>
      <Typography variant="caption" sx={{ fontFamily: 'monospace', color: 'text.secondary' }}>{brushRadius}px</Typography>
      <IconButton size="small" onClick={() => increaseBrushRadius()} disabled={brushRadius >= MAX_BRUSH_RADIUS}
        aria-label="Increase brush radius" sx={{ ...floatingBtnSx(), width: 26, height: 26 }}>
        <AddIcon sx={{ fontSize: 14 }} />
      </IconButton>
    </Box>
  );
};

const ToolBar: React.FC<ToolBarProps> = ({
  onOpenCellposeConfig,
  onOpenSamBoxConfig,
  cellposeConfigOpen = false,
  cellposeAvailable = false,
  microSamAvailable = false,
  aiBoxReady = false,
  isRunningCellpose,
  disabled = false,
  onExpanderClick,
}) => {
  const activeTool = useAnnotationStore((s) => s.activeTool);
  const setActiveTool = useAnnotationStore((s) => s.setActiveTool);
  const drawMode = useAnnotationStore((s) => s.drawMode);
  const setDrawMode = useAnnotationStore((s) => s.setDrawMode);
  const brush = drawMode === 'brush';

  // Full Image Segmentation only needs one of the two backends up. It's
  // disabled solely when both the Cellpose-SAM and μSAM services are down.
  const segmentationUnavailable = !cellposeAvailable && !microSamAvailable;

  const tool = (id: AnnotationTool, rest: Omit<BoxItem, 'id' | 'onClick'>): BoxItem =>
    ({ id, active: activeTool === id, onClick: () => setActiveTool(id), ...rest });

  const groups: BoxItem[][] = [
    [
      tool('move', {
        name: 'Move', shortcut: 'M', icon: <OpenWithIcon fontSize="small" />,
        description: 'Pan and navigate the image',
      }),
      tool('select', {
        name: 'Select', shortcut: 'S', icon: <NearMeIcon fontSize="small" />,
        description: 'Click a mask to select it, or drag a box to select every mask it touches. Shift adds to the selection, Del deletes',
      }),
      tool('polygon', {
        name: 'Draw Mask', shortcut: 'D', icon: brush ? <BrushIcon fontSize="small" /> : <PolylineIcon fontSize="small" />,
        description: brush
          ? 'Paint with a circular brush along the mask edge. Start inside a mask to expand it. Double-click this button for lasso mode.'
          : 'Drag to draw the outline of a mask. Start inside a mask to expand it. Double-click this button for brush mode.',
        onDoubleClick: () => setDrawMode(brush ? 'lasso' : 'brush'),
        below: brush && <BrushSize />,
      }),
      tool('cutter', {
        name: 'Cut Mask', shortcut: 'C', icon: <ContentCutIcon fontSize="small" />,
        description: 'Draw a line across an existing mask to split it',
      }),
      tool('eraser', {
        name: 'Eraser', shortcut: 'E', icon: <AutoFixOffIcon fontSize="small" />,
        description: 'Paint to remove areas from an existing mask',
      }),
      {
        ...tool('expander', {
          name: 'Expand Mask', shortcut: 'A', icon: <ImagesearchRollerIcon fontSize="small" />,
          description: 'Paint to add area to an existing mask',
        }),
        // Merges two or more selected masks instead, like the key A.
        onClick: onExpanderClick ?? (() => setActiveTool('expander')),
      },
    ],
    [
      {
        id: 'cellpose', ai: true, name: 'Full Image Segmentation', icon: <AutoAwesomeIcon fontSize="small" />,
        // Model-agnostic on purpose, since the models on offer change.
        description: 'Select your model for automatic segmentation',
        active: cellposeConfigOpen,
        onClick: onOpenCellposeConfig,
        disabled: isRunningCellpose || segmentationUnavailable,
        reason: segmentationUnavailable ? 'Segmentation services are currently unavailable' : undefined,
        notice: segmentationUnavailable ? 'Service offline' : undefined,
      },
      {
        ...tool('sambox', {
          ai: true, name: 'Interactive Segmentation', shortcut: 'B', icon: <HighlightAltIcon fontSize="small" />,
          description: 'Draw a box around a cell for a one-click AI mask',
        }),
        // Always the model dialog, ready or not. The key B goes straight to
        // the tool once it is ready.
        onClick: onOpenSamBoxConfig,
        disabled: !microSamAvailable,
        hint: aiBoxReady ? undefined : 'Click to choose a model.',
        reason: 'The micro-sam segmentation service is currently offline',
      },
    ],
  ];

  return (
    <ItemBox
      box="tools"
      title="Annotation Tools"
      noun="toolbar"
      side="left"
      aria-label="Annotation tools"
      disabled={disabled}
      groups={groups}
    />
  );
};

export default ToolBar;
