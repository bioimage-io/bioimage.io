import React, { useEffect, useRef } from 'react';
import { Box, ButtonBase, Divider, IconButton, Tooltip, Typography } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import { PanelBoxId, usePanelExpansion } from './hooks/usePanelExpansion';
import { useResponsiveLayout } from './hooks/useResponsiveLayout';
import { floatingBtnSx, floatingPanelSx, iconSlotSx, reducedMotionSx } from './floatingPanelStyles';

/** The width of an open box, and of the Save button below them. */
export const BOX_WIDTH = 224;

interface FloatingBoxProps {
  box: PanelBoxId;
  title: string;
  /** What the open and close buttons call it: "Collapse {noun}". */
  noun: string;
  side: 'left' | 'right';
  /** What the closed box shows in a strip, one icon each. */
  strip: React.ReactNode;
  children: React.ReactNode;
  role?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  /** Dimmed and without effect, for a visitor who may not annotate here. */
  disabled?: boolean;
}

/**
 * The frame every box of the annotate page shares: a header that closes it
 * into a strip of icons, and a body that scrolls on its own when the page is
 * too low for all of it.
 */
export const FloatingBox: React.FC<FloatingBoxProps> = ({
  box, title, noun, side, strip, children, disabled = false, ...rest
}) => {
  const { isStacked, isTight, isCompact } = useResponsiveLayout();
  const isOpen = usePanelExpansion((s) => s.open[box]);
  const setOpen = usePanelExpansion((s) => s.setOpen);

  // The header and the open button take each other's place, so the focus moves
  // along for someone who works with the keyboard.
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const toggled = useRef(false);
  const toggle = () => {
    toggled.current = true;
    setOpen(box, !isOpen, isTight);
  };
  useEffect(() => {
    if (toggled.current) toggleRef.current?.focus();
    toggled.current = false;
  }, [isOpen]);

  const towardsEdge = isStacked
    ? (side === 'left' ? ExpandLessIcon : ExpandMoreIcon)
    : (side === 'left' ? ChevronLeftIcon : ChevronRightIcon);
  const awayFromEdge = isStacked
    ? (side === 'left' ? ExpandMoreIcon : ExpandLessIcon)
    : (side === 'left' ? ChevronRightIcon : ChevronLeftIcon);
  const CloseIcon = towardsEdge;
  const OpenIcon = awayFromEdge;

  const frame = {
    ...floatingPanelSx,
    display: 'flex',
    minHeight: 0,
    maxHeight: '100%',
    flex: '0 1 auto',
    opacity: disabled ? 0.45 : 1,
    pointerEvents: disabled ? 'none' : 'auto',
    transition: 'opacity 150ms ease-out',
  } as const;

  if (!isOpen) {
    return (
      <Box
        {...rest}
        aria-disabled={disabled || undefined}
        sx={{
          ...frame,
          flexDirection: isStacked ? 'row' : 'column',
          alignItems: 'center',
          width: 'fit-content',
          maxWidth: '100%',
          p: isCompact ? 0.75 : 0.5,
          gap: isCompact ? 0.75 : 0.5,
          overflow: 'auto',
          '& > *': { flexShrink: 0 },
        }}
      >
        <StripButton
          name={`Expand ${noun}`}
          tooltip={`${title}: open`}
          side={side}
          icon={<OpenIcon fontSize="small" />}
          onClick={toggle}
          buttonRef={toggleRef}
        />
        <Divider flexItem orientation={isStacked ? 'vertical' : 'horizontal'} sx={{ opacity: 0.35 }} />
        {strip}
      </Box>
    );
  }

  return (
    <Box
      {...rest}
      aria-disabled={disabled || undefined}
      sx={{ ...frame, flexDirection: 'column', width: isStacked ? '100%' : BOX_WIDTH, p: 1, pb: 0 }}
    >
      <Box
        component="button"
        type="button"
        ref={toggleRef}
        onClick={toggle}
        aria-label={`Collapse ${noun}`}
        aria-expanded
        sx={{
          display: 'flex',
          flexDirection: side === 'left' ? 'row' : 'row-reverse',
          alignItems: 'center',
          gap: 0.5,
          flexShrink: 0,
          px: 1,
          py: isCompact ? 1 : 0.6,
          mb: 0.5,
          minHeight: isCompact ? 44 : undefined,
          border: 'none',
          borderRadius: 1.5,
          font: 'inherit',
          cursor: 'pointer',
          touchAction: 'manipulation',
          bgcolor: 'rgba(0,0,0,0.04)',
          transition: 'background-color 140ms ease',
          '&:hover': { bgcolor: 'rgba(0,0,0,0.08)' },
          '&:focus-visible': { outline: '2px solid #7c3aed', outlineOffset: 1 },
        }}
      >
        <Typography
          variant="caption"
          component="span"
          sx={{
            flex: 1, textAlign: 'left', fontWeight: 700, color: 'text.secondary',
            textTransform: 'uppercase', letterSpacing: 1, fontSize: '0.58rem',
          }}
        >
          {title}
        </Typography>
        <CloseIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', pb: 1, '& > *': { flexShrink: 0 } }}>
        {children}
      </Box>
    </Box>
  );
};

/** One icon of a closed box. */
export const StripButton: React.FC<{
  name: string;
  icon: React.ReactNode;
  side: 'left' | 'right';
  onClick?: () => void;
  onDoubleClick?: () => void;
  tooltip?: string;
  disabled?: boolean;
  tool?: string;
  sx?: object;
  pressed?: boolean;
  buttonRef?: React.Ref<HTMLButtonElement>;
}> = ({ name, icon, side, onClick, onDoubleClick, tooltip, disabled, tool, sx, pressed, buttonRef }) => {
  const { isStacked, isCompact } = useResponsiveLayout();
  const placement = isStacked ? (side === 'left' ? 'bottom' : 'top') : side === 'left' ? 'right' : 'left';
  return (
    <Tooltip title={tooltip ?? name} placement={placement}>
      <span>
        <IconButton
          ref={buttonRef}
          size={isCompact ? 'medium' : 'small'}
          data-tool={tool}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
          disabled={disabled}
          aria-label={name}
          aria-pressed={pressed}
          sx={{ ...floatingBtnSx(), ...(isCompact ? { minWidth: 44, minHeight: 44 } : {}), ...sx }}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
};

/** One thing the user can press in a box: the same in its open and closed form. */
export interface BoxItem {
  /** Also the `data-tool` the guide and the tests find it by. */
  id: string;
  name: string;
  /** The accessible name, when the visible one is too short. */
  label?: string;
  shortcut?: string;
  description: string;
  icon: React.ReactNode;
  onClick: () => void;
  onDoubleClick?: () => void;
  /** Chosen now. */
  active?: boolean;
  /** One of the AI tools, which share a tint. */
  ai?: boolean;
  /** Turns something on and off, and is on now. Shown with a switch. */
  on?: boolean;
  /** Something the user should look at. The text shows also without help texts. */
  notice?: string;
  disabled?: boolean;
  /** Why it is disabled. */
  reason?: string;
  /** What pressing it does first, for the tooltip of the closed box. */
  hint?: string;
  /** Shown right below it in the open box. */
  below?: React.ReactNode;
}

const colourOf = ({ active, ai, notice }: BoxItem, rest: string) =>
  active ? (ai ? 'secondary.main' : 'primary.main') : notice ? 'warning.main' : rest;

const tintOf = ({ active, ai }: BoxItem) => {
  const rgb = ai ? '156,39,176' : '25,118,210';
  return {
    bgcolor: active ? `rgba(${rgb},0.12)` : ai ? `rgba(${rgb},0.06)` : 'transparent',
    borderColor: active ? `rgba(${rgb},0.28)` : 'transparent',
    '&:hover': { bgcolor: active ? `rgba(${rgb},0.16)` : ai ? `rgba(${rgb},0.11)` : 'rgba(0,0,0,0.05)' },
  };
};

/** Whether an item that turns something on and off is on. The whole row is the button. */
const SwitchMark: React.FC<{ on: boolean }> = ({ on }) => (
  <Box aria-hidden="true" sx={{
    width: 28, height: 16, p: '2px', borderRadius: 8, flexShrink: 0, alignSelf: 'center',
    bgcolor: on ? 'primary.main' : 'rgba(15,23,42,0.28)', transition: 'background-color 140ms ease',
  }}>
    <Box sx={{
      width: 12, height: 12, borderRadius: '50%', bgcolor: '#fff', transform: on ? 'translateX(12px)' : 'none',
      transition: 'transform 140ms cubic-bezier(0.23, 1, 0.32, 1)', ...reducedMotionSx,
    }} />
  </Box>
);

const ItemRow: React.FC<{ item: BoxItem; side: 'left' | 'right' }> = ({ item, side }) => {
  const { isCompact, isStacked } = useResponsiveLayout();
  const helpTexts = usePanelExpansion((s) => s.helpTexts);
  // Without the help texts a pointer still finds them.
  const hint = item.disabled && item.reason ? item.reason : helpTexts ? '' : item.description;
  const text = item.notice ?? (helpTexts ? item.description : '');
  return (
    <>
      <Tooltip title={hint} placement={isStacked ? 'top' : side === 'left' ? 'right' : 'left'} enterDelay={400} disableInteractive>
        <span style={{ width: '100%', display: 'flex' }}>
          <ButtonBase
            onClick={item.onClick}
            onDoubleClick={item.onDoubleClick}
            disabled={item.disabled}
            data-tool={item.id}
            aria-label={item.label ?? item.name}
            {...(item.on === undefined ? {} : { role: 'switch', 'aria-checked': item.on })}
            sx={{
              display: 'flex', alignItems: text ? 'flex-start' : 'center', justifyContent: 'flex-start', gap: 1,
              px: 1, py: isCompact ? 1 : text ? 0.7 : 0.45, flex: 1, minWidth: 0, textAlign: 'left',
              borderRadius: 1.5, border: '1px solid', ...tintOf(item),
              minHeight: isCompact ? 48 : undefined,
              touchAction: 'manipulation',
              transition: 'background-color 140ms ease, transform 140ms cubic-bezier(0.23, 1, 0.32, 1)',
              '&:active': { transform: 'scale(0.98)' },
              '&.Mui-disabled': { opacity: 0.45 },
              ...reducedMotionSx,
            }}
          >
            <Box sx={{ ...iconSlotSx, color: colourOf(item, 'text.secondary'), mt: text ? 0.2 : 0 }}>{item.icon}</Box>
            <Box sx={{ minWidth: 0, flex: item.on === undefined ? undefined : 1 }}>
              <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.6 }}>
                <Typography variant="caption" fontWeight={600} color={colourOf(item, 'text.primary')} data-testid="row-title" sx={{ minWidth: 0 }}>
                  {item.name}
                </Typography>
                {item.shortcut && !isCompact && (
                  <Typography component="span" sx={{
                    fontSize: '0.58rem', color: 'text.secondary', fontFamily: 'monospace',
                    bgcolor: 'rgba(0,0,0,0.06)', px: 0.5, borderRadius: 0.5, lineHeight: 1.6, flexShrink: 0, mt: 0.15,
                  }}>
                    {item.shortcut}
                  </Typography>
                )}
              </Box>
              {text && (
                <Typography variant="caption" color={item.notice ? 'warning.main' : 'text.secondary'} display="block"
                  data-testid="row-help" sx={{ fontSize: '0.63rem', lineHeight: 1.3, mt: 0.1 }}>
                  {text}
                </Typography>
              )}
            </Box>
            {item.on !== undefined && <SwitchMark on={item.on} />}
          </ButtonBase>
        </span>
      </Tooltip>
      {item.below}
    </>
  );
};

/** A box that is a list of things to press, in groups with a line between them. */
export const ItemBox: React.FC<Omit<FloatingBoxProps, 'strip' | 'children'> & { groups: BoxItem[][] }> = ({ groups, ...box }) => {
  const { isStacked } = useResponsiveLayout();
  return (
    <FloatingBox
      {...box}
      role="toolbar"
      strip={groups.map((items, g) => (
        <React.Fragment key={items[0].id}>
          {g > 0 && <Divider flexItem orientation={isStacked ? 'vertical' : 'horizontal'} sx={{ opacity: 0.35 }} />}
          {items.map((item) => (
            <StripButton
              key={item.id}
              tool={item.id}
              name={item.label ?? item.name}
              tooltip={item.disabled && item.reason ? item.reason : `${item.name}${item.shortcut ? ` (${item.shortcut})` : ''}${item.notice ? `. ${item.notice}` : ''}${item.hint ? `. ${item.hint}` : ''}`}
              side={box.side}
              icon={item.icon}
              onClick={item.onClick}
              onDoubleClick={item.onDoubleClick}
              disabled={item.disabled}
              pressed={item.on}
              sx={{ color: item.on ? 'primary.main' : colourOf(item, 'inherit'), border: '1px solid', ...tintOf(item) }}
            />
          ))}
        </React.Fragment>
      ))}
    >
      {groups.map((items, g) => (
        <React.Fragment key={items[0].id}>
          {g > 0 && <Divider sx={{ my: 0.5 }} />}
          {items.map((item) => <ItemRow key={item.id} item={item} side={box.side} />)}
        </React.Fragment>
      ))}
    </FloatingBox>
  );
};
