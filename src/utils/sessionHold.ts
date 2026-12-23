/**
 * Keeping somebody signed in while their work depends on it.
 *
 * When the connection to the server drops, the site tries to reconnect twice within seconds and then
 * signs the user out, which also leaves the page they were on. That is right for an idle tab. For
 * somebody uploading a large file it means that half a minute without wifi ends the upload and takes
 * the page away. While anything holds the session, the site keeps trying instead.
 */
let holds = 0;

/** Hold the session until the returned function is called. Calling that twice is harmless. */
export function holdSession(): () => void {
  let released = false;
  holds += 1;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
  };
}

export const isSessionHeld = (): boolean => holds > 0;
