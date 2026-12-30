import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SourceFileKind, type QualityStatus } from '@prisma/client';
import {
  parseKtiPage,
  parseKtiLocations,
  joinKtiRegister,
  parseKtiProtocolPage,
  ktiPoolAliases,
  type KtiPlace,
} from '@veevalve/core';
import { importKtiRegister, replaceKtiPoints } from './kti-import';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { WebPushService } from '../web-push/web-push.service';

const API = 'https://kti.tehik.ee/gateway/api-public/facilities';
const DEFAULT_ALLOWED_FEED_HOSTS = ['kti.tehik.ee'];
const DEFAULT_FEED_FETCH_TIMEOUT_MS = 20000;
const DEFAULT_MAX_FEED_BYTES = 32 * 1024 * 1024;
const registers = [
  {
    type: 'POOL',
    locations: SourceFileKind.POOL_LOCATIONS,
    samples: SourceFileKind.POOL_SAMPLES,
    xml: 'swimming-pools',
    quality: 'pools',
  },
  {
    type: 'BEACH',
    locations: SourceFileKind.BEACH_LOCATIONS,
    samples: SourceFileKind.BEACH_SAMPLES,
    xml: 'swimming-places',
    quality: 'swimming-places',
  },
] as const;
interface FeedDescriptor {
  scope?: string;
  fileKind: SourceFileKind;
  url: string;
}
// Vercel’s standalone TypeScript build can expose an empty global Response interface.
interface FetchLikeResponse {
  status: number;
  ok: boolean;
  headers: {
    get(name: string): string | null;
  };
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

export interface SyncSummary {
  aliasFeedsChecked: number;
  aliasFeedsFailed: number;
  feedsChecked: number;
  feedsFailed: number;
  feedsChanged: number;
  feedsUnchanged: number;
  feedsNotFound: number;
  feedsSkippedByInterval: number;
  metadataRowsProcessed: number;
  sampleRowsProcessed: number;
  sampleRowsInserted: number;
  statusChanges: number;
}

@Injectable()
export class WaterQualityService {
  private readonly logger = new Logger(WaterQualityService.name);
  private readonly allowedFeedHosts = this.resolveAllowedFeedHosts();
  private readonly feedFetchTimeoutMs = Math.max(
    1,
    this.readPositiveInteger(
      process.env.TERVISEAMET_FETCH_TIMEOUT_MS,
      DEFAULT_FEED_FETCH_TIMEOUT_MS,
    ),
  );
  private readonly maxFeedBytes = Math.max(
    1,
    this.readPositiveInteger(process.env.TERVISEAMET_MAX_FEED_BYTES, DEFAULT_MAX_FEED_BYTES),
  );
  private readonly internalSyncCronEnabled = this.readBoolean(
    process.env.ENABLE_INTERNAL_SYNC_CRON,
    process.env.NODE_ENV !== 'production',
  );
  private hasLoggedDisabledInternalCron = false;
  private syncInFlight: Promise<SyncSummary> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly webPushService: WebPushService,
  ) {}

  @Cron('21,51 * * * *')
  async scheduledSync(): Promise<void> {
    if (!this.internalSyncCronEnabled) {
      if (!this.hasLoggedDisabledInternalCron) {
        this.logger.log(
          'Internal sync cron is disabled. Use an external scheduler to call POST /water-quality/sync.',
        );
        this.hasLoggedDisabledInternalCron = true;
      }
      return;
    }

    await this.syncFromTerviseamet({ force: false });
  }

  async syncFromTerviseamet(options: { force?: boolean } = {}): Promise<SyncSummary> {
    if (this.syncInFlight) {
      this.logger.warn(
        'Sync requested while a previous sync is still running. Reusing active run.',
      );
      return this.syncInFlight;
    }

    const runningSync = this.runSyncFromTerviseamet(options).finally(() => {
      if (this.syncInFlight === runningSync) {
        this.syncInFlight = null;
      }
    });
    this.syncInFlight = runningSync;
    return runningSync;
  }

  private async runSyncFromTerviseamet(options: { force?: boolean }): Promise<SyncSummary> {
    const summary: SyncSummary = {
      aliasFeedsChecked: 0,
      aliasFeedsFailed: 0,
      feedsChecked: 0,
      feedsFailed: 0,
      feedsUnchanged: 0,
      feedsChanged: 0,
      feedsSkippedByInterval: 0,
      feedsNotFound: 0,
      metadataRowsProcessed: 0,
      sampleRowsProcessed: 0,
      sampleRowsInserted: 0,
      statusChanges: 0,
    };
    let pools: KtiPlace[] = [];
    for (const register of registers) {
      const { type, locations, samples, xml, quality } = register;
      const metadata = { fileKind: locations, url: `${API}/${xml}/xml` };
      const readings = {
        fileKind: samples,
        url: `${API}/${quality}/water-quality/search?page=1&size=1000`,
      };
      summary.feedsChecked += 2;
      const states = await this.prisma.sourceSyncState.findMany({
        where: { fileKind: { in: [locations, samples] }, year: 0, source: 'TERVISEAMET_KTI' },
      });
      if (
        options.force === false &&
        states.length === 2 &&
        states.every(
          (state) =>
            !state.lastError &&
            state.contentHash &&
            state.lastCheckedAt &&
            Date.now() - state.lastCheckedAt.getTime() < 29 * 60000,
        )
      ) {
        summary.feedsSkippedByInterval += 2;
        continue;
      }

      // Both bodies are needed for a consistent snapshot even when only one changed.
      const [locationFeed, qualityFeed] = await Promise.all([
        this.fetchFeed(metadata, (body) => parseKtiLocations(body, type)),
        this.fetchFeed(readings, (body) => parseKtiPage(body, type, 1)),
      ]);
      if (!locationFeed || !qualityFeed) {
        summary.feedsFailed += 2;
        continue;
      }
      try {
        const pages = [qualityFeed.data];
        for (let page = 2; page <= qualityFeed.data.totalPages; page++) {
          const url = new URL(readings.url);
          url.searchParams.set('page', String(page));
          const next = await this.fetchFeed({ ...readings, url: url.href }, (body) =>
            parseKtiPage(body, type, page),
          );
          if (!next) throw new Error('Failed to fetch KTI page');
          pages.push(next.data);
        }
        const rows = joinKtiRegister(pages, locationFeed.data);
        // Hash normalized records, excluding volatile order and unrelated operator details.
        const sorted = rows.sort((a, b) => a.id.localeCompare(b.id));
        const hashes = new Map<SourceFileKind, string>([
          [
            locations,
            this.hash(
              sorted.map(
                ({
                  id,
                  name,
                  displayName,
                  facilityName,
                  samplingPoints,
                  address,
                  coordinate,
                  sourceUrl,
                }) => ({
                  displayName,
                  facilityName,
                  samplingPoints,
                  id,
                  name,
                  address,
                  coordinate,
                  sourceUrl,
                }),
              ),
            ),
          ],
          [samples, this.hash(sorted.map(({ id, reading }) => ({ id, reading })))],
        ]);
        const changed = [metadata, readings].filter(
          (feed) =>
            !states.some(
              (state) =>
                state.fileKind === feed.fileKind &&
                state.contentHash === hashes.get(feed.fileKind) &&
                !state.lastError,
            ),
        );
        if (changed.length) {
          const result = await importKtiRegister(this.prisma, type, rows);
          summary.metadataRowsProcessed += rows.length;
          summary.sampleRowsProcessed += result.processed;
          summary.sampleRowsInserted += result.inserted;
          summary.statusChanges += result.transitions.length;
          for (const transition of result.transitions) {
            await this.notifyStatusChange(
              transition.placeId,
              transition.name,
              transition.previous,
              transition.current,
            );
          }
        }
        for (const feed of [metadata, readings]) {
          const response = feed === metadata ? locationFeed : qualityFeed;
          await this.recordFeedState({
            descriptor: feed,
            statusCode: 200,
            error: null,
            contentHash: hashes.get(feed.fileKind),
            markChanged: changed.includes(feed),
            ...response.headers,
          });
        }
        if (type === 'POOL') pools = rows;
        summary.feedsChanged += changed.length;
        summary.feedsUnchanged += 2 - changed.length;
      } catch (error) {
        summary.feedsFailed += 2;
        this.logger.error(
          `KTI ${type} import failed`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
    // Enrich only after both quality registers have published.
    if (pools.length) {
      try {
        const result = await this.refreshPoolAliases(pools);
        summary.aliasFeedsChecked = result.checked;
        summary.aliasFeedsFailed = result.failed;
      } catch (error) {
        this.logger.error(
          'KTI alias refresh failed',
          error instanceof Error ? error.stack : undefined,
        );
        summary.aliasFeedsFailed++;
      }
    }
    return summary;
  }

  async refreshPoolAliases(pools: KtiPlace[], limit = 10) {
    const fileKind = SourceFileKind.POOL_FACILITIES;
    const states = await this.prisma.sourceSyncState.findMany({
      where: { fileKind, source: 'TERVISEAMET_KTI', year: 0 },
    });
    const byId = new Map(states.map((state) => [state.scope, state]));
    const checkedAt = (id: string) => byId.get(id)?.lastCheckedAt?.getTime() ?? 0;
    const ids = [...new Set(pools.flatMap((p) => (p.facilityId ? [p.facilityId] : [])))]
      .filter((id) => Date.now() - checkedAt(id) > (byId.get(id)?.lastError ? 3600000 : 86400000))
      .sort((a, b) => checkedAt(a) - checkedAt(b))
      .slice(0, limit);
    let failed = 0;
    let checked = 0;
    const deadline = Date.now() + 30000;
    for (const id of ids) {
      if (Date.now() >= deadline) break;
      checked++;
      const feed = {
        fileKind,
        scope: id,
        url: API + '/swimming-pools/' + id + '/test-protocol-data/search?page=1&size=1000',
      };
      try {
        const pages: ReturnType<typeof parseKtiProtocolPage>[] = [];
        let headers;
        for (let page = 1; page <= (pages[0]?.totalPages ?? 1); page++) {
          const url = new URL(feed.url);
          url.searchParams.set('page', String(page));
          const response = await this.fetchFeed({ ...feed, url: url.href }, (body) =>
            parseKtiProtocolPage(body, id, page),
          );
          if (!response) break;
          headers ??= response.headers;
          pages.push(response.data);
        }
        const members = pools
          .filter((p) => p.facilityId === id)
          .map((p) => p.id)
          .sort();
        const points = ktiPoolAliases(pages).filter((point) => members.includes(point.id));
        const contentHash = this.hash({ members, points });
        const markChanged = byId.get(id)?.contentHash !== contentHash;
        if (markChanged) {
          await this.prisma.$transaction(async (tx) => {
            const places = await tx.place.findMany({
              where: { ktiId: { in: members } },
              select: { id: true, ktiId: true },
            });
            if (places.length !== members.length) throw new Error('Missing KTI pool');
            const placeIds = new Map(places.map((p) => [p.ktiId, p.id]));
            await replaceKtiPoints(
              tx,
              [...placeIds.values()],
              points.map((p) => ({ placeId: placeIds.get(p.id)!, name: p.name })),
            );
          });
        }
        await this.recordFeedState({
          descriptor: feed,
          statusCode: 200,
          error: null,
          contentHash,
          markChanged,
          ...headers,
        });
      } catch (error) {
        failed++;
        this.logger.warn('KTI alias refresh failed for ' + id + ': ' + String(error));
      }
    }
    return { checked, failed };
  }

  private hash(data: unknown) {
    return createHash('sha256').update(JSON.stringify(data)).digest('hex');
  }

  private async fetchFeed<T>(descriptor: FeedDescriptor, parse: (body: string) => T) {
    let statusCode: number | null = null;
    try {
      const validation = this.validateFeedUrl(descriptor.url);
      if (validation) throw new Error(validation);
      const fetched: unknown = await fetch(descriptor.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(this.feedFetchTimeoutMs),
      });
      const response = this.assertFetchLikeResponse(fetched);
      statusCode = response.status;
      if (statusCode !== 200) throw new Error(`Unexpected HTTP status ${statusCode}`);
      const length = Number(response.headers.get('content-length'));
      if (length > this.maxFeedBytes) throw new Error('KTI response exceeds size limit');
      const body = await this.readResponseTextWithLimit(response, this.maxFeedBytes);
      const data = parse(body);
      // A killed function must never leave an unfinished snapshot marked as published.
      await this.recordFeedState({ descriptor, statusCode, error: 'KTI import incomplete' });
      return {
        data,
        headers: {
          contentLength: Buffer.byteLength(body),
          etag: response.headers.get('etag'),
          lastModified: response.headers.get('last-modified'),
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'KTI download failed';
      await this.recordFeedState({ descriptor, statusCode, error: message });
      this.logger.warn(`KTI ${descriptor.fileKind}: ${message}`);
      return null;
    }
  }

  private resolveAllowedFeedHosts(): Set<string> {
    const configuredHosts = (process.env.TERVISEAMET_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((host) => host.trim().toLowerCase().replace(/\.$/, ''))
      .filter((host) => host.length > 0);

    const hosts = new Set<string>(
      configuredHosts.length > 0 ? configuredHosts : DEFAULT_ALLOWED_FEED_HOSTS,
    );

    if (process.env.NODE_ENV !== 'production') {
      hosts.add('localhost');
      hosts.add('127.0.0.1');
      hosts.add('::1');
      hosts.add('[::1]');
    }

    return hosts;
  }

  private validateFeedUrl(url: string): string | null {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return `Invalid feed URL: ${url}`;
    }

    const host = parsedUrl.hostname.toLowerCase().replace(/\.$/, '');
    if (!this.allowedFeedHosts.has(host)) {
      return `Feed host is not allowlisted: ${host}`;
    }

    const isLocalDevHost =
      host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    const isHttpLocalDevAllowed =
      process.env.NODE_ENV !== 'production' && isLocalDevHost && parsedUrl.protocol === 'http:';

    if (parsedUrl.protocol !== 'https:' && !isHttpLocalDevAllowed) {
      return `Feed URL must use HTTPS (got ${parsedUrl.protocol})`;
    }

    return null;
  }

  private readPositiveInteger(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(value ?? '', 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return fallback;
    }

    return parsed;
  }

  private readBoolean(value: string | undefined, fallback: boolean): boolean {
    if (!value) {
      return fallback;
    }

    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }

    return fallback;
  }

  private async readResponseTextWithLimit(
    response: FetchLikeResponse,
    maxBytes: number,
  ): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) {
      const text = await response.text();
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > maxBytes) {
        throw new Error(`Feed exceeds max allowed size (${String(maxBytes)} bytes)`);
      }
      return text;
    }

    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      if (!value) {
        continue;
      }

      totalLength += value.byteLength;
      if (totalLength > maxBytes) {
        await reader.cancel();
        throw new Error(`Feed exceeds max allowed size (${String(maxBytes)} bytes)`);
      }

      chunks.push(value);
    }

    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return new TextDecoder('utf-8').decode(merged);
  }

  private assertFetchLikeResponse(response: unknown): FetchLikeResponse {
    if (!response || typeof response !== 'object') {
      throw new Error('Feed response is not an object.');
    }

    const candidate = response as Partial<FetchLikeResponse>;
    const hasStatus = typeof candidate.status === 'number';
    const hasOk = typeof candidate.ok === 'boolean';
    const hasText = typeof candidate.text === 'function';
    const hasHeadersObject = !!candidate.headers && typeof candidate.headers === 'object';
    const hasHeadersGetter =
      hasHeadersObject && typeof (candidate.headers as { get?: unknown }).get === 'function';
    const body = candidate.body as { getReader?: unknown } | null | undefined;
    const hasValidBody = body == null || typeof body.getReader === 'function';

    if (hasStatus && hasOk && hasText && hasHeadersGetter && hasValidBody) {
      return candidate as FetchLikeResponse;
    }

    throw new Error('Feed response is missing required fetch fields.');
  }

  private async recordFeedState(args: {
    descriptor: FeedDescriptor;
    statusCode: number | null;
    error: string | null;
    etag?: string | null;
    lastModified?: string | null;
    contentLength?: number;
    contentHash?: string;
    markChanged?: boolean;
  }) {
    const { fileKind, url, scope = '' } = args.descriptor;
    const now = new Date();
    const data = {
      source: 'TERVISEAMET_KTI' as const,
      url,
      lastStatusCode: args.statusCode,
      lastError: args.error,
      lastCheckedAt: now,
      lastChangedAt: args.markChanged ? now : undefined,
      contentHash: args.contentHash,
      contentLength: args.contentLength,
      etag: args.etag,
      lastModified: args.lastModified,
    };
    await this.prisma.sourceSyncState.upsert({
      where: { fileKind_year_scope: { fileKind, year: 0, scope } },
      create: { fileKind, year: 0, scope, ...data },
      update: data,
    });
  }
  private async notifyStatusChange(
    placeId: string,
    placeName: string,
    previousStatus: QualityStatus,
    currentStatus: QualityStatus,
  ): Promise<void> {
    const subscriptions = await this.prisma.notificationPreference.findMany({
      where: {
        placeId,
        qualityChangeAlert: true,
        enabled: true,
      },
      select: {
        userId: true,
      },
    });

    await Promise.all(
      subscriptions.map((subscription) =>
        this.notificationsService.queueStatusChangeAlert({
          userId: subscription.userId,
          placeId,
          placeName,
          previousStatus,
          currentStatus,
        }),
      ),
    );

    await this.webPushService.sendStatusChangeNotifications({
      placeId,
      previousStatus,
      currentStatus,
    });
  }
}
