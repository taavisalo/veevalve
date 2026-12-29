// The feed scheduler runs twice an hour. Coalesce timer and resume events so
// returning to a stale view refreshes immediately without duplicate requests.
export const createLiveRefresh = (refresh: () => void) => {
  let lastRefresh = Date.now();
  return (active: boolean) => {
    const now = Date.now();
    if (!active || (now >= lastRefresh && now - lastRefresh < 5 * 60_000)) return;
    lastRefresh = now;
    refresh();
  };
};
