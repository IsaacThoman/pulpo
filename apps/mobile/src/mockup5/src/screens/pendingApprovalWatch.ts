export const PENDING_APPROVAL_POLL_MS = 45_000;

/**
 * Pending accounts get no realtime events, so approval is looked up instead: when the app returns
 * to the foreground (`resumed`), and every so often while it stays there.
 */
export function watchPendingApproval(
  appState: {
    readonly currentState: string | null;
    addEventListener(event: 'change', listener: (state: string) => void): { remove(): void };
  },
  check: (resumed: boolean) => Promise<unknown>,
  intervalMs = PENDING_APPROVAL_POLL_MS,
): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  let checking = false;
  const run = (resumed: boolean) => {
    if (checking) return;
    checking = true;
    void check(resumed).catch(() => undefined).finally(() => { checking = false; });
  };
  const stop = () => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };
  const start = () => { timer = setInterval(() => run(false), intervalMs); };
  const subscription = appState.addEventListener('change', (state) => {
    if (state !== 'active') return stop();
    if (timer !== null) return;
    run(true);
    start();
  });
  if (appState.currentState === 'active') start();
  return () => {
    subscription.remove();
    stop();
  };
}
