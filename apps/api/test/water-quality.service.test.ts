import { SourceFileKind } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { NotificationsService } from '../src/notifications/notifications.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { WaterQualityService } from '../src/water-quality/water-quality.service';
import type { WebPushService } from '../src/web-push/web-push.service';

const createService = () =>
  new WaterQualityService(
    {} as PrismaService,
    {} as NotificationsService,
    {} as WebPushService,
  ) as unknown as {
    feedIntervalMs(fileKind: SourceFileKind): number;
  };

describe('WaterQualityService sync intervals', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks sample feeds every 30 minutes during active polling windows', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-01T00:00:00.000Z'));

    const service = createService();

    expect(service.feedIntervalMs(SourceFileKind.POOL_SAMPLES)).toBe(30 * 60 * 1000);
    expect(service.feedIntervalMs(SourceFileKind.BEACH_SAMPLES)).toBe(30 * 60 * 1000);
  });

  it('keeps metadata and off-season beach sample feeds on a daily interval', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const service = createService();
    const dayMs = 24 * 60 * 60 * 1000;

    expect(service.feedIntervalMs(SourceFileKind.POOL_FACILITIES)).toBe(dayMs);
    expect(service.feedIntervalMs(SourceFileKind.POOL_LOCATIONS)).toBe(dayMs);
    expect(service.feedIntervalMs(SourceFileKind.BEACH_LOCATIONS)).toBe(dayMs);
    expect(service.feedIntervalMs(SourceFileKind.BEACH_SAMPLES)).toBe(dayMs);
  });
});

describe('feed completion and recovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const setup = () => {
    let state: Record<string, unknown> = { contentHash: 'legacy', etag: 'old' };
    const sourceSyncState = {
      findUnique: async () => state,
      upsert: async ({ update }: { update: Record<string, unknown> }) => {
        state = { ...state, ...update };
      },
    };
    const service = new WaterQualityService(
      { sourceSyncState } as unknown as PrismaService,
      {} as NotificationsService,
      {} as WebPushService,
    );
    const url = 'https://vtiav.sm.ee/test.xml';
    const feed = { fileKind: SourceFileKind.POOL_SAMPLES, year: 2026, url };
    const internals = service as unknown as {
      buildFeedDescriptors(): (typeof feed)[];
      refreshLatestStatuses(ids: Set<string>): Promise<number>;
    };
    vi.spyOn(internals, 'buildFeedDescriptors').mockReturnValue([feed]);
    return { service, internals, feed, state: () => state };
  };

  it('replays interrupted imports before accepting validators or skipping by interval', async () => {
    const { service, internals, state } = setup();
    const fetch = vi.fn(
      async () =>
        new Response('<basseini_veeproovid/>', {
          headers: { 'content-type': 'application/xml', etag: 'new' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(internals, 'refreshLatestStatuses').mockRejectedValueOnce(new Error('interrupted'));
    await expect(service.syncFromTerviseamet()).rejects.toThrow('interrupted');
    expect(state()).toMatchObject({
      contentHash: null,
      etag: null,
      lastError: 'Import incomplete',
    });
    await expect(service.syncFromTerviseamet({ force: false })).resolves.toMatchObject({
      feedsChanged: 1,
      feedsFailed: 0,
    });
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({ headers: {} }),
    );
    expect(state()).toMatchObject({
      contentHash: expect.stringMatching(/^v2:/),
      etag: 'new',
      lastError: null,
    });
    await expect(service.syncFromTerviseamet()).resolves.toMatchObject({ feedsUnchanged: 1 });
    expect(fetch).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ headers: { 'If-None-Match': 'new' } }),
    );
  });

  it('reports failed downloads separately from absent annual files', async () => {
    const { service } = setup();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 })),
    );
    await expect(service.syncFromTerviseamet()).resolves.toMatchObject({
      feedsFailed: 1,
      feedsNotFound: 0,
    });
    await expect(service.syncFromTerviseamet()).resolves.toMatchObject({
      feedsFailed: 0,
      feedsNotFound: 1,
    });
  });
});
