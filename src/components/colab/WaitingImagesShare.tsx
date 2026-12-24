import React, { useEffect, useRef } from 'react';
import { useHyphaStore } from '../../store/hyphaStore';
import { releaseFolder, renewFolderService, useMountedFolder } from '../../store/mountedFolder';
import { shareWaitingImages } from './waitingImages';

/**
 * Shares the mounted folder while any page under `/colab` is open. It stands
 * beside those pages, inside the kernel's provider: leaving them ends the
 * kernel, and with it the folder.
 */
const WaitingImagesShare: React.FC = () => {
  const { server } = useHyphaStore();
  const artifactId = useMountedFolder((s) => s.folder?.artifactId ?? null);
  useEffect(() => releaseFolder, []);
  // The folder's service was found over one connection. A new one needs it anew.
  const foundOver = useRef<unknown>(null);
  useEffect(() => {
    if (!server || !artifactId) {
      foundOver.current = null;
      return;
    }
    const renew = foundOver.current !== null && foundOver.current !== server;
    foundOver.current = server;
    if (renew) renewFolderService(server).catch((err) => console.warn('[WaitingImagesShare] the folder was not found again:', err));
  }, [server, artifactId]);
  useEffect(
    () => (server && artifactId ? shareWaitingImages(server, artifactId) : undefined),
    [server, artifactId],
  );
  return null;
};

export default WaitingImagesShare;
