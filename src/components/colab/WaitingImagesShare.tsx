import React, { useEffect } from 'react';
import { useHyphaStore } from '../../store/hyphaStore';
import { releaseFolder, useMountedFolder } from '../../store/mountedFolder';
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
  useEffect(
    () => (server && artifactId ? shareWaitingImages(server, artifactId) : undefined),
    [server, artifactId],
  );
  return null;
};

export default WaitingImagesShare;
