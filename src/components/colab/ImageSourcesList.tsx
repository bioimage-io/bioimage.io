import React from 'react';

/**
 * Where the images of a dataset come from, above the image list. A folder is
 * removed here; an uploaded or a linked image is removed on its own row below.
 */

export interface ImageSourcesListProps {
  folder: { name: string; waiting: number; mounted: boolean; shared?: boolean } | null;
  /** Everyone who is logged in may annotate this dataset. */
  isPublic?: boolean;
  uploaded: number;
  linked: number;
  uploadProgress: { current: number; total: number } | null;
  busy: boolean;
  onUnmount: () => void;
  onMountAgain: () => void;
  onUploadAll: () => void;
}

const images = (n: number) => `${n} ${n === 1 ? 'image' : 'images'}`;
const linkClass = 'text-xs font-medium text-purple-700 hover:text-purple-900 disabled:opacity-50 transition-colors';

const ImageSourcesList: React.FC<ImageSourcesListProps> = ({
  folder,
  isPublic = false,
  uploaded,
  linked,
  uploadProgress,
  busy,
  onUnmount,
  onMountAgain,
  onUploadAll,
}) => {
  if (!folder && uploaded + linked === 0) return null;
  return (
    <ul aria-label="Image sources" data-testid="image-sources" className="px-4 py-2 space-y-1.5 border-b border-gray-100 text-xs text-gray-600">
      {folder && (
        <li data-testid="source-folder">
          <div className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-medium text-gray-800" title={folder.name}>
              {folder.name}
            </span>
            {folder.mounted ? (
              <button type="button" onClick={onUnmount} disabled={busy || !!uploadProgress} className={linkClass}>
                Unmount
              </button>
            ) : (
              <>
                <button type="button" onClick={onMountAgain} disabled={busy} className={linkClass}>
                  Mount again
                </button>
                <button type="button" onClick={onUnmount} disabled={busy} className={linkClass}>
                  Remove
                </button>
              </>
            )}
          </div>
          <div className="flex items-baseline gap-2">
            <span className="flex-1">
              {!folder.mounted
                ? `Not mounted, ${folder.waiting} not uploaded`
                : folder.waiting > 0
                ? `${folder.waiting} not uploaded yet`
                : 'All images uploaded'}
            </span>
            {folder.mounted && folder.waiting > 0 && (
              <button type="button" onClick={onUploadAll} disabled={!!uploadProgress} className={linkClass}>
                {uploadProgress ? `Uploading ${uploadProgress.current}/${uploadProgress.total}...` : 'Upload all'}
              </button>
            )}
          </div>
          {folder.mounted && folder.shared && folder.waiting > 0 && (
            <p className="text-gray-500">
              Annotators see these file names. An image is uploaded when somebody opens it.
              {isPublic && ' This dataset is public, so everyone who is logged in sees them.'}
            </p>
          )}
        </li>
      )}
      {uploaded > 0 && <li>{images(uploaded)} uploaded</li>}
      {linked > 0 && <li>{images(linked)} linked from a remote OME-Zarr</li>}
    </ul>
  );
};

export default ImageSourcesList;
