import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsService } from '../src/notifications/notifications.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { WaterQualityService } from '../src/water-quality/water-quality.service';
import type { WebPushService } from '../src/web-push/web-push.service';
import { matchKtiPlaces } from '../src/water-quality/kti-identities';
import { importKtiRegister } from '../src/water-quality/kti-import';

vi.mock('../src/water-quality/kti-import', () => ({ importKtiRegister: vi.fn() }));

const id = '11111111-1111-1111-1111-111111111111';
const testProtocol = { lastSamplingTime: '2026-11-01T10:00:00+02:00', lastAssessment: 'COMPLIES' };
const fixtures = (url: string) => {
  const pools = url.includes('pools/');
  if (url.endsWith('/xml'))
    return new Response(
      pools
        ? `<SwimmingPools><SwimmingPool><PoolSystems><PoolSystem><Pools><Pool><Id>${id}</Id></Pool></Pools></PoolSystem></PoolSystems></SwimmingPool></SwimmingPools>`
        : `<SwimmingPlaces><SwimmingPlace><Id>${id}</Id></SwimmingPlace></SwimmingPlaces>`,
    );
  return Response.json({
    page: 1,
    totalElements: 1,
    totalPages: 1,
    facilities: [
      {
        id,
        name: 'Example',
        facilityType: pools ? 'POOL' : 'SWIMMING_PLACE',
        relatedSwimmingPool: { id },
        testProtocol,
      },
    ],
  });
};

function setup() {
  const states = new Map<string, Record<string, unknown>>();
  const sourceSyncState = {
    findMany: async ({ where }: { where: { fileKind: string | { in: string[] } } }) =>
      typeof where.fileKind === 'string'
        ? [{ scope: id, lastCheckedAt: new Date() }]
        : where.fileKind.in.map((k) => states.get(k)).filter(Boolean),
    upsert: async ({
      create,
      update,
    }: {
      create: { fileKind: string };
      update: Record<string, unknown>;
    }) => {
      states.set(create.fileKind, { ...(states.get(create.fileKind) ?? create), ...update });
    },
  };
  const service = new WaterQualityService(
    { sourceSyncState } as unknown as PrismaService,
    {} as NotificationsService,
    {} as WebPushService,
  );
  vi.mocked(importKtiRegister).mockResolvedValue({ inserted: 1, processed: 1, transitions: [] });
  const fetch = vi.fn(fixtures);
  vi.stubGlobal('fetch', fetch);
  return { service, states, fetch };
}

describe('KTI sync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });
  it('links unique names once and prioritizes immutable IDs over later renames', () => {
    const existing = { id: 'old', externalId: '1', ktiId: null, nameEt: 'Üks' };
    expect(matchKtiPlaces([existing], [{ id, name: 'üks' }]).get(id)).toEqual(existing);
    expect(
      matchKtiPlaces(
        [existing],
        [
          { id, name: 'Üks' },
          { id: 'other', name: 'Üks' },
        ],
      ).size,
    ).toBe(0);
    expect(matchKtiPlaces([{ ...existing, ktiId: id }], [{ id, name: 'New' }]).get(id)?.id).toBe(
      'old',
    );
  });
  it('only publishes complete pairs, skips unchanged snapshots and retries interrupted writes', async () => {
    const { service, states, fetch } = setup();
    vi.mocked(importKtiRegister).mockRejectedValueOnce(new Error('interrupted'));
    expect(await service.syncFromTerviseamet()).toMatchObject({ feedsFailed: 2, feedsChanged: 2 });
    expect(states.get('POOL_SAMPLES')?.lastError).toBeTruthy();
    expect(await service.syncFromTerviseamet({ force: false })).toMatchObject({
      feedsChanged: 2,
      feedsSkippedByInterval: 2,
    });
    expect(await service.syncFromTerviseamet()).toMatchObject({
      feedsUnchanged: 4,
      feedsFailed: 0,
      sampleRowsInserted: 0,
    });
    expect(fetch).toHaveBeenCalledTimes(10);
    expect(importKtiRegister).toHaveBeenCalledTimes(3);
  });
  it('keeps the previous snapshot on a failed or missing feed and still imports the other register', async () => {
    const { service, fetch, states } = setup();
    fetch.mockImplementationOnce(() => new Response(null, { status: 404 }));
    expect(await service.syncFromTerviseamet()).toMatchObject({
      feedsFailed: 2,
      sampleRowsInserted: 1,
    });
    expect(states.get('POOL_LOCATIONS')?.lastStatusCode).toBe(404);
    expect(importKtiRegister).toHaveBeenCalledTimes(1);
  });
  it('enforces the host allowlist and response size limit', async () => {
    vi.stubEnv('TERVISEAMET_ALLOWED_HOSTS', 'example.org');
    const blocked = setup();
    expect((await blocked.service.syncFromTerviseamet()).feedsFailed).toBe(4);
    expect(blocked.fetch).not.toHaveBeenCalled();
    vi.stubEnv('TERVISEAMET_ALLOWED_HOSTS', 'kti.tehik.ee');
    vi.stubEnv('TERVISEAMET_MAX_FEED_BYTES', '10');
    const small = setup();
    expect((await small.service.syncFromTerviseamet()).feedsFailed).toBe(4);
    expect(importKtiRegister).not.toHaveBeenCalled();
  });
});
