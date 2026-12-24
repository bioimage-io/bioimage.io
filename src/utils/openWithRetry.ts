/**
 * Open something that may never answer, and open it again when somebody asks for it.
 *
 * It is there for the image viewer of the model runner. That is a page of another site in a frame:
 * when one of its files is lost on the way it never finishes, and nothing here can see why. So there
 * is no failure to react to, only a wait that goes on, and the person waiting decides.
 */
export async function openWithRetry<T>(options: {
  open: () => Promise<T>;
  /** Resolves when somebody asks for another try. Called once for each try. */
  askedAgain: () => Promise<void>;
  /** Whether this is still what is being waited for. One that was replaced keeps quiet. */
  isCurrent: () => boolean;
  /** The try ended with an error. Nothing happens until somebody asks again. */
  onFailure: (error: unknown) => void;
  /** Before another try: whatever is left of the last one has to go. */
  onAgain: () => void;
}): Promise<T> {
  for (;;) {
    const again = options.askedAgain();
    const outcome = await Promise.race([
      options.open().then(
        (value) => ({ kind: 'opened' as const, value }),
        (error: unknown) => ({ kind: 'failed' as const, error }),
      ),
      again.then(() => ({ kind: 'again' as const })),
    ]);
    if (outcome.kind === 'opened') return outcome.value;
    if (outcome.kind === 'failed') {
      if (options.isCurrent()) options.onFailure(outcome.error);
      await again;
    }
    options.onAgain();
  }
}
