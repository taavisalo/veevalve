import { expect, it, vi } from 'vitest';
import { createLiveRefresh } from '../src/quality/live-refresh';

it('waits for the foreground and coalesces timer, focus and resume events', () => {
  vi.useFakeTimers();
  try {
    const refresh = vi.fn();
    const tick = createLiveRefresh(refresh);
    vi.advanceTimersByTime(299_999);
    tick(true);
    vi.advanceTimersByTime(1);
    tick(false);
    expect(refresh).not.toHaveBeenCalled();
    tick(true);
    tick(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300_000);
    tick(true);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
