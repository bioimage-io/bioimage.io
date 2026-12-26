import React, { useRef } from 'react';
import UndoIcon from '@mui/icons-material/Undo';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import CenterFocusStrongIcon from '@mui/icons-material/CenterFocusStrong';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import ContrastIcon from '@mui/icons-material/Contrast';
import FilterListIcon from '@mui/icons-material/FilterList';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import SchoolIcon from '@mui/icons-material/School';
import NotesIcon from '@mui/icons-material/Notes';
import { useAnnotationStore } from '../../store/annotationStore';
import { BoxItem, ItemBox } from './FloatingBox';
import { usePanelExpansion } from './hooks/usePanelExpansion';

export interface ActionPanelProps {
  onUndo: () => void;
  onResetView: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onClearAll: () => void;
  onToggleCLAHE: () => void;
  onOpenMaskFilter: () => void;
  onUploadAnnotation: (file: File) => void;
  onShowTutorial: () => void;
  isCLAHEActive: boolean;
  isLowContrast?: boolean;
  /** True while the page has no viewable session (access denied or login
   * required, colab-rework-plan.md §19 item 10): dims the whole panel and
   * blocks interaction so it reads as non-interactive rather than just
   * being covered up. */
  disabled?: boolean;
}

/**
 * What is done now and then: with the image, with the annotations, and the help.
 * Save is not one of them. It has its own button, which nothing can hide.
 */
const ActionPanel: React.FC<ActionPanelProps> = ({
  onUndo, onResetView, onZoomIn, onZoomOut, onClearAll, onToggleCLAHE, onOpenMaskFilter, onUploadAnnotation, onShowTutorial,
  isCLAHEActive, isLowContrast = false, disabled = false,
}) => {
  const canUndo = useAnnotationStore((s) => s.canUndo);
  const labelName = useAnnotationStore((s) => s.activeLabel?.name);
  const helpTexts = usePanelExpansion((s) => s.helpTexts);
  const toggleHelpTexts = usePanelExpansion((s) => s.toggleHelpTexts);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const groups: BoxItem[][] = [
    [
      {
        id: 'fit', name: 'Fit to Image', shortcut: '0', icon: <CenterFocusStrongIcon fontSize="small" />,
        description: 'Reset the view to show the full image', onClick: onResetView,
      },
      {
        id: 'zoom-in', name: 'Zoom In', shortcut: '+', icon: <ZoomInIcon fontSize="small" />,
        description: 'Increase magnification', onClick: onZoomIn,
      },
      {
        id: 'zoom-out', name: 'Zoom Out', shortcut: '-', icon: <ZoomOutIcon fontSize="small" />,
        description: 'Decrease magnification', onClick: onZoomOut,
      },
      {
        id: 'clahe', name: isCLAHEActive ? 'Restore Original' : 'Enhance Contrast', label: 'Enhance Contrast',
        icon: <ContrastIcon fontSize="small" />,
        description: 'CLAHE contrast enhancement', onClick: onToggleCLAHE,
        active: isCLAHEActive,
        notice: isLowContrast && !isCLAHEActive ? 'Low contrast detected' : undefined,
      },
    ],
    [
      {
        id: 'undo', name: 'Undo', shortcut: 'Ctrl+Z', icon: <UndoIcon fontSize="small" />,
        description: 'Revert last annotation change', onClick: onUndo, disabled: !canUndo,
      },
      {
        id: 'clear', name: 'Clear All', label: 'Clear All masks of this label', icon: <DeleteSweepIcon fontSize="small" />,
        description: `Remove all ${labelName ?? ''} masks from this image`.replace('  ', ' '), onClick: onClearAll,
      },
      {
        id: 'filter', name: 'Filter Masks', label: 'Filter Masks by Area', icon: <FilterListIcon fontSize="small" />,
        description: 'Remove masks below a minimum area', onClick: onOpenMaskFilter,
      },
      {
        id: 'upload', name: 'Import Annotation', icon: <UploadFileIcon fontSize="small" />,
        description: 'From a mask image (PNG or TIFF) or a GeoJSON file', onClick: () => fileInputRef.current?.click(),
      },
    ],
    [
      {
        id: 'tutorial', name: 'Show tutorial', icon: <SchoolIcon fontSize="small" />,
        description: 'A short tour of this page', onClick: onShowTutorial,
      },
      {
        id: 'help-texts', name: 'Show help texts', icon: <NotesIcon fontSize="small" />,
        description: 'A line about each button, as here', onClick: toggleHelpTexts, on: helpTexts,
      },
    ],
  ];

  return (
    <>
      <ItemBox box="actions" title="Actions" noun="actions" side="right" aria-label="Annotation actions" disabled={disabled} groups={groups} />
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: 'none' }}
        accept=".geojson,.json,.png,.tif,.tiff,application/geo+json,application/json,image/png,image/tiff"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) { onUploadAnnotation(f); e.target.value = ''; }
        }}
      />
    </>
  );
};

export default ActionPanel;
