import React, { useEffect, useId, useRef, useState } from 'react';

/** The one place on the dataset page where images are added. */

export interface AddImagesMenuProps {
  /** This browser can keep a folder open instead of uploading it. */
  canMount: boolean;
  /** A folder is already mounted. One at a time. */
  folderMounted: boolean;
  /** Set while images are being added: the button says this and cannot be pressed. */
  busyLabel?: string | null;
  onMountFolder: () => void;
  onUploadFiles: () => void;
  onUploadFolder: () => void;
  onLinkRemote: () => void;
  /** The page's one next step, so shown as the primary button. */
  primary?: boolean;
  testId?: string;
}

const AddImagesMenu: React.FC<AddImagesMenuProps> = ({
  canMount,
  folderMounted,
  busyLabel,
  onMountFolder,
  onUploadFiles,
  onUploadFolder,
  onLinkRemote,
  primary = false,
  testId,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + step + items.length) % items.length]?.focus();
  };

  const item = (title: string, hint: string, onPick: () => void, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        setOpen(false);
        onPick();
      }}
      className="block w-full px-3 py-2 text-left rounded-lg hover:bg-purple-50 focus-visible:bg-purple-50 focus:outline-none disabled:opacity-50 disabled:hover:bg-transparent disabled:cursor-not-allowed"
    >
      <span className="block text-sm font-medium text-gray-800">{title}</span>
      <span className="block text-xs text-gray-500">{hint}</span>
    </button>
  );

  return (
    <div ref={wrapRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!!busyLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid={testId}
        className={
          primary
            ? 'inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-semibold shadow-sm transition-[transform,background-color] duration-150 active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed'
            : 'inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-[transform,background-color,border-color] duration-150 active:scale-[0.97] disabled:opacity-60 disabled:cursor-not-allowed'
        }
      >
        {busyLabel ?? 'Add images'}
        {!busyLabel && (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        )}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Add images"
          className={`absolute top-full z-30 mt-1.5 w-72 max-w-[calc(100vw-2rem)] p-1.5 bg-white border border-gray-200 rounded-xl shadow-lg animate-scaleIn ${
            primary ? 'right-0 origin-top-right' : 'left-0 origin-top-left'
          }`}
        >
          {canMount
            ? item(
                'Mount a folder',
                folderMounted ? 'Unmount the current folder first' : 'Each image is uploaded when it is opened',
                onMountFolder,
                folderMounted,
              )
            : item('Upload a folder', 'PNG, JPEG or TIFF', onUploadFolder)}
          {item('Upload files', 'PNG, JPEG or TIFF', onUploadFiles)}
          {item('Link a remote OME-Zarr', 'The image stays at its address', onLinkRemote)}
        </div>
      )}
    </div>
  );
};

export default AddImagesMenu;
