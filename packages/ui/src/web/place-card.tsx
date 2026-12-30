import {
  isKtiReportUrl,
  isWaterQualityReadingStale,
  t,
  type AppLocale,
  type PlaceType,
  type PlaceWithLatestReading,
  type QualityStatus,
} from '@veevalve/core/client';
import { useState } from 'react';

export interface PlaceCardProps {
  place: PlaceWithLatestReading;
  locale?: AppLocale;
  referenceTimeIso?: string;
  isFavorite?: boolean;
  favoriteUpdating?: boolean;
  distanceMeters?: number;
  onToggleFavorite?: (placeId: string) => void;
}

const GOOGLE_MAPS_SEARCH_URL = 'https://www.google.com/maps/search/';
const TERVISEAMET_REPORT_URL = 'https://vtiav.sm.ee/frontpage/show';

const formatDistanceMeters = (
  distanceMeters: number | undefined,
  locale: AppLocale,
): string | undefined => {
  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters)) {
    return undefined;
  }

  const localeCode = locale === 'en' ? 'en-GB' : 'et-EE';
  if (distanceMeters < 1_000) {
    const roundedMeters = Math.max(0, Math.round(distanceMeters / 50) * 50);
    return `${new Intl.NumberFormat(localeCode, { maximumFractionDigits: 0 }).format(roundedMeters)} m`;
  }

  const kilometers = distanceMeters / 1_000;
  const maximumFractionDigits = kilometers < 10 ? 1 : 0;

  return `${new Intl.NumberFormat(localeCode, {
    maximumFractionDigits,
  }).format(kilometers)} km`;
};

const formatSampledAtRelative = (
  sampledAtIso: string,
  locale: AppLocale,
  referenceTimeIso: string | undefined,
): string => {
  const sampledDate = toValidDate(sampledAtIso);
  if (!sampledDate) {
    return sampledAtIso;
  }

  const referenceDate = toValidDate(referenceTimeIso ?? '') ?? new Date();
  const diffMs = sampledDate.getTime() - referenceDate.getTime();
  const absDiffMs = Math.abs(diffMs);

  const relativeUnits = [
    { unit: 'year', milliseconds: 365 * 24 * 60 * 60 * 1000 },
    { unit: 'month', milliseconds: 30 * 24 * 60 * 60 * 1000 },
    { unit: 'week', milliseconds: 7 * 24 * 60 * 60 * 1000 },
    { unit: 'day', milliseconds: 24 * 60 * 60 * 1000 },
    { unit: 'hour', milliseconds: 60 * 60 * 1000 },
    { unit: 'minute', milliseconds: 60 * 1000 },
    { unit: 'second', milliseconds: 1000 },
  ] as const;

  const matchedUnit = relativeUnits.find(({ milliseconds }) => absDiffMs >= milliseconds);
  const formatter = new Intl.RelativeTimeFormat(locale === 'en' ? 'en-GB' : 'et-EE', {
    numeric: 'always',
    style: 'long',
  });

  if (!matchedUnit) {
    return formatter.format(0, 'second');
  }

  const amount = Math.round(diffMs / matchedUnit.milliseconds);
  return formatter.format(amount, matchedUnit.unit);
};

const toValidDate = (value: string): Date | undefined => {
  const parsedDate = new Date(value);
  return Number.isNaN(parsedDate.getTime()) ? undefined : parsedDate;
};

const buildGoogleMapsSearchUrl = (address: string): string => {
  const url = new URL(GOOGLE_MAPS_SEARCH_URL);
  url.searchParams.set('api', '1');
  url.searchParams.set('query', address);
  return url.toString();
};

const toTerviseametTabId = (placeType: PlaceType): string => (placeType === 'POOL' ? 'U' : 'SV');

const buildTerviseametReportUrl = (externalId: string, placeType: PlaceType): string => {
  const url = new URL(TERVISEAMET_REPORT_URL);
  url.searchParams.set('id', externalId);
  url.searchParams.set('active_tab_id', toTerviseametTabId(placeType));
  return url.toString();
};

const mergeUniqueDetails = (details: string[], fallbackDetail: string | undefined): string[] => {
  const merged: string[] = [];
  const seen = new Set<string>();

  for (const candidate of details) {
    const detail = candidate.trim();
    if (!detail) {
      continue;
    }

    const key = detail.toLocaleLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    merged.push(detail);
  }

  if (merged.length > 0) {
    return merged;
  }

  const fallback = fallbackDetail?.trim() ?? '';
  if (!fallback) {
    return merged;
  }

  merged.push(fallback);
  return merged;
};

type StatusTone = QualityStatus | 'STALE';

const getStatusCardBorderClass = (tone: StatusTone): string => {
  if (tone === 'STALE') {
    return 'border-amber-300 dark:border-amber-300/60';
  }

  if (tone === 'BAD') {
    return 'border-rose-200 dark:border-rose-400/40';
  }

  if (tone === 'GOOD') {
    return 'border-emerald-200 dark:border-teal-400/30';
  }

  return 'border-slate-200 dark:border-slate-600';
};

const getStatusPanelClass = (tone: StatusTone): string => {
  if (tone === 'STALE') {
    return 'border-amber-300 bg-gradient-to-r from-amber-100 to-amber-50 dark:border-amber-300/50 dark:from-amber-500/20 dark:to-amber-400/10';
  }

  if (tone === 'BAD') {
    return 'border-rose-300 bg-gradient-to-r from-rose-100 to-rose-50 dark:border-rose-400/50 dark:from-rose-500/20 dark:to-rose-400/10';
  }

  if (tone === 'GOOD') {
    return 'border-emerald-300 bg-gradient-to-r from-emerald-100 to-emerald-50 dark:border-teal-300/50 dark:from-teal-400/20 dark:to-emerald-400/10';
  }

  return 'border-slate-300 bg-gradient-to-r from-slate-100 to-slate-50 dark:border-slate-500 dark:from-slate-700/50 dark:to-slate-800/60';
};

const getStatusPanelTextClass = (tone: StatusTone): string => {
  if (tone === 'STALE') {
    return 'text-amber-950 dark:text-amber-100';
  }

  if (tone === 'BAD') {
    return 'text-rose-900 dark:text-rose-100';
  }

  if (tone === 'GOOD') {
    return 'text-emerald-900 dark:text-teal-50';
  }

  return 'text-slate-800 dark:text-slate-100';
};

const getStatusIconWrapClass = (tone: StatusTone): string => {
  if (tone === 'STALE') {
    return 'bg-amber-200 text-amber-900 dark:bg-amber-300/25 dark:text-amber-100';
  }

  if (tone === 'BAD') {
    return 'bg-rose-200 text-rose-800 dark:bg-rose-300/25 dark:text-rose-100';
  }

  if (tone === 'GOOD') {
    return 'bg-emerald-200 text-emerald-800 dark:bg-teal-300/25 dark:text-teal-50';
  }

  return 'bg-slate-200 text-slate-700 dark:bg-slate-600 dark:text-slate-100';
};

const getStatusSymbol = (tone: StatusTone): string => {
  if (tone === 'STALE' || tone === 'BAD') {
    return '!';
  }

  if (tone === 'GOOD') {
    return '✓';
  }

  return '?';
};

const statusLabelKeyByStatus: Record<
  QualityStatus,
  'qualityGood' | 'qualityBad' | 'qualityUnknown'
> = {
  GOOD: 'qualityGood',
  BAD: 'qualityBad',
  UNKNOWN: 'qualityUnknown',
};

export const PlaceCard = ({
  place,
  locale = 'et',
  referenceTimeIso,
  isFavorite = false,
  favoriteUpdating = false,
  distanceMeters,
  onToggleFavorite,
}: PlaceCardProps) => {
  const placeName = locale === 'en' ? place.nameEn : place.nameEt;
  const placeAddress = locale === 'en' ? place.addressEn : place.addressEt;
  const missingAddressText = locale === 'en' ? 'Address unavailable' : 'Aadress puudub';
  const latestSampleLabel = locale === 'en' ? 'Last sample:' : 'Viimane proov:';
  const mapsSearchQuery =
    place.type === 'BEACH'
      ? [placeName, place.municipality].filter((part) => part.trim().length > 0).join(', ')
      : (placeAddress ?? placeName);
  const [showExactSampledAt, setShowExactSampledAt] = useState(false);
  const [showBadDetails, setShowBadDetails] = useState(false);
  const [showGoodReport, setShowGoodReport] = useState(false);

  const sampledDate = place.latestReading ? toValidDate(place.latestReading.sampledAt) : undefined;
  const exactSampledAtIso = place.latestReading
    ? (sampledDate?.toISOString() ?? place.latestReading.sampledAt)
    : undefined;
  const relativeSampledAt = place.latestReading
    ? formatSampledAtRelative(place.latestReading.sampledAt, locale, referenceTimeIso)
    : undefined;
  const mapsAddressUrl = mapsSearchQuery ? buildGoogleMapsSearchUrl(mapsSearchQuery) : undefined;
  const reportExternalId = place.externalId.trim();
  const fullReportUrl = isKtiReportUrl(place.latestReading?.sourceUrl)
    ? place.latestReading.sourceUrl
    : reportExternalId.length > 0
      ? buildTerviseametReportUrl(reportExternalId, place.type)
      : undefined;
  const openAddressLabel =
    locale === 'en'
      ? `Open location in Google Maps: ${mapsSearchQuery ?? ''}`
      : `Ava asukoht Google Mapsis: ${mapsSearchQuery ?? ''}`;
  const toggleFavoriteLabel =
    locale === 'en'
      ? isFavorite
        ? 'Remove from favorites'
        : 'Add to favorites'
      : isFavorite
        ? 'Eemalda lemmikutest'
        : 'Lisa lemmikutesse';
  const toggleFavoriteUpdatingLabel =
    locale === 'en' ? 'Updating favorite...' : 'Uuendan lemmikut...';
  const favoriteButtonLabel = favoriteUpdating ? toggleFavoriteUpdatingLabel : toggleFavoriteLabel;
  const formattedDistance = formatDistanceMeters(distanceMeters, locale);
  const distanceLabel = formattedDistance
    ? locale === 'en'
      ? `Approximately ${formattedDistance} away`
      : `Ligikaudu ${formattedDistance} kaugusel`
    : undefined;
  const status = place.latestReading?.status ?? 'UNKNOWN';
  const isLatestReadingStale = place.latestReading
    ? isWaterQualityReadingStale(place.latestReading.sampledAt, referenceTimeIso)
    : false;
  const statusTone: StatusTone = isLatestReadingStale ? 'STALE' : status;
  const statusLabel = t(statusLabelKeyByStatus[status], locale);
  const isBadStatus = status === 'BAD';
  const badDetailCandidates =
    locale === 'en'
      ? (place.latestReading?.badDetailsEn ?? place.latestReading?.badDetailsEt ?? [])
      : (place.latestReading?.badDetailsEt ?? place.latestReading?.badDetailsEn ?? []);
  const statusReason = place.latestReading
    ? locale === 'en'
      ? place.latestReading.statusReasonEn
      : place.latestReading.statusReasonEt
    : undefined;
  const badDetails = mergeUniqueDetails(badDetailCandidates, statusReason);
  const badDetailsToggleLabel =
    locale === 'en'
      ? showBadDetails
        ? 'Hide details'
        : 'Show details'
      : showBadDetails
        ? 'Peida detailid'
        : 'Näita detaile';
  const goodReportToggleLabel =
    locale === 'en'
      ? showGoodReport
        ? 'Hide report'
        : 'Show report'
      : showGoodReport
        ? 'Peida raport'
        : 'Näita raportit';
  const statusPanelTitle = locale === 'en' ? 'Water quality' : 'Vee kvaliteet';
  const statusInlineHint = isLatestReadingStale
    ? locale === 'en'
      ? 'Info may be old'
      : 'Info võib olla aegunud'
    : status === 'BAD'
      ? showBadDetails
        ? locale === 'en'
          ? 'Hide details'
          : 'Peida detailid'
        : locale === 'en'
          ? 'Show details'
          : 'Näita detaile'
      : status === 'GOOD'
        ? fullReportUrl
          ? goodReportToggleLabel
          : locale === 'en'
            ? 'Compliant'
            : 'Korras'
        : locale === 'en'
          ? 'No rating'
          : 'Hinnang puudub';
  const statusInlineHintTitle = isLatestReadingStale
    ? locale === 'en'
      ? 'Last sample is over 3 months old'
      : 'Proov on üle 3 kuu vana'
    : undefined;
  const badDetailsFallbackText =
    locale === 'en'
      ? 'The source did not include additional detailed reasons.'
      : 'Allikandmed ei sisaldanud täpsemaid põhjuseid.';
  const fullReportLabel =
    locale === 'en' ? 'Open full report on Terviseamet' : 'Ava täielik raport Terviseameti lehel';
  const fullReportLink = fullReportUrl ? (
    <a
      href={fullReportUrl}
      target="_blank"
      rel="noopener noreferrer nofollow external"
      referrerPolicy="no-referrer"
      className={`mt-2 inline-flex items-center gap-1 text-xs font-medium underline decoration-dotted underline-offset-2 ${
        isLatestReadingStale
          ? 'text-amber-800 hover:text-amber-900 dark:text-amber-200 dark:hover:text-amber-100'
          : status === 'GOOD'
            ? 'text-emerald-700 hover:text-emerald-800 dark:text-teal-200 dark:hover:text-teal-100'
            : 'text-rose-700 hover:text-rose-800 dark:text-rose-200 dark:hover:text-rose-100'
      }`}
    >
      <span>{fullReportLabel}</span>
      <span aria-hidden>↗</span>
    </a>
  ) : null;

  return (
    <article
      className={`relative overflow-visible rounded-xl border bg-card p-4 shadow-card transition hover:-translate-y-0.5 ${getStatusCardBorderClass(statusTone)} ${
        showExactSampledAt ? 'z-30' : ''
      }`}
    >
      <header className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-ink">{placeName}</h3>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600 dark:text-slate-400">
            <span>{place.municipality}</span>
            {formattedDistance ? (
              <>
                <span aria-hidden className="text-slate-300 dark:text-slate-600">
                  •
                </span>
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-100 bg-emerald-50 px-1.5 py-0.5 text-xs font-semibold leading-none text-emerald-800 dark:border-teal-400/25 dark:bg-teal-300/10 dark:text-teal-100"
                  aria-label={distanceLabel}
                >
                  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-3 w-3">
                    <path
                      d="M10 2.5a5.5 5.5 0 0 0-5.5 5.5c0 3.9 4.5 8.8 5.1 9.4a.6.6 0 0 0 .8 0c.6-.6 5.1-5.5 5.1-9.4A5.5 5.5 0 0 0 10 2.5Zm0 7.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"
                      fill="currentColor"
                    />
                  </svg>
                  <span>{formattedDistance}</span>
                </span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onToggleFavorite ? (
            <button
              type="button"
              aria-label={favoriteButtonLabel}
              aria-pressed={isFavorite}
              aria-busy={favoriteUpdating}
              title={favoriteButtonLabel}
              onClick={() => onToggleFavorite(place.id)}
              disabled={favoriteUpdating}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full border text-base leading-none transition ${
                favoriteUpdating
                  ? 'cursor-wait border-accent/40 bg-emerald-50 text-accent dark:bg-teal-300/10'
                  : isFavorite
                    ? 'border-amber-300 bg-amber-50 text-amber-600 dark:border-amber-300/50 dark:bg-amber-300/10 dark:text-amber-200'
                    : 'border-emerald-100 bg-white text-slate-500 hover:border-amber-300 hover:text-amber-600 dark:border-teal-400/20 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-amber-300/60 dark:hover:text-amber-200'
              }`}
            >
              {favoriteUpdating ? (
                <span
                  aria-hidden="true"
                  className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent"
                />
              ) : isFavorite ? (
                '★'
              ) : (
                '☆'
              )}
            </button>
          ) : null}
        </div>
      </header>
      {isBadStatus ? (
        <div className={`mt-3 w-full rounded-xl border p-3 ${getStatusPanelClass(statusTone)}`}>
          <button
            type="button"
            onClick={() => setShowBadDetails((value) => !value)}
            aria-expanded={showBadDetails}
            title={badDetailsToggleLabel}
            className={`w-full text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 ${
              isLatestReadingStale ? 'focus-visible:ring-amber-400' : 'focus-visible:ring-rose-400'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-black ${getStatusIconWrapClass(statusTone)}`}
                >
                  {getStatusSymbol(statusTone)}
                </span>
                <div>
                  <p
                    className={`text-[11px] font-semibold uppercase tracking-wide ${getStatusPanelTextClass(statusTone)}`}
                  >
                    {statusPanelTitle}
                  </p>
                  <p
                    className={`mt-0.5 text-sm font-extrabold leading-tight ${getStatusPanelTextClass(statusTone)}`}
                  >
                    {statusLabel}
                    <span
                      className="ml-1.5 text-xs font-semibold opacity-90"
                      title={statusInlineHintTitle}
                    >
                      • {statusInlineHint}
                    </span>
                  </p>
                </div>
              </div>
              <span
                className={`text-lg font-bold ${getStatusPanelTextClass(statusTone)}`}
                aria-hidden
              >
                {showBadDetails ? '▾' : '▸'}
              </span>
            </div>
          </button>
          {showBadDetails ? (
            <div
              className={`mt-2 border-t pt-2 ${
                isLatestReadingStale
                  ? 'border-amber-200/80 dark:border-amber-300/30'
                  : 'border-rose-200/80 dark:border-rose-300/30'
              }`}
            >
              {badDetails.length > 0 ? (
                <ul className="list-disc space-y-1 pl-4 text-xs text-rose-900 dark:text-rose-100">
                  {badDetails.map((detail) => (
                    <li key={`${place.id}-bad-detail-${detail}`} className="leading-5">
                      {detail}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-rose-800 dark:text-rose-100">{badDetailsFallbackText}</p>
              )}
              {fullReportLink}
            </div>
          ) : null}
        </div>
      ) : (
        <div className={`mt-3 rounded-xl border p-3 ${getStatusPanelClass(statusTone)}`}>
          {status === 'GOOD' && fullReportUrl ? (
            <button
              type="button"
              onClick={() => setShowGoodReport((value) => !value)}
              aria-expanded={showGoodReport}
              title={goodReportToggleLabel}
              className={`w-full text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 ${
                isLatestReadingStale
                  ? 'focus-visible:ring-amber-400'
                  : 'focus-visible:ring-emerald-400'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-black ${getStatusIconWrapClass(statusTone)}`}
                  >
                    {getStatusSymbol(statusTone)}
                  </span>
                  <div>
                    <p
                      className={`text-[11px] font-semibold uppercase tracking-wide ${getStatusPanelTextClass(statusTone)}`}
                    >
                      {statusPanelTitle}
                    </p>
                    <p
                      className={`mt-0.5 text-sm font-extrabold leading-tight ${getStatusPanelTextClass(statusTone)}`}
                    >
                      {statusLabel}
                      <span
                        className="ml-1.5 text-xs font-semibold opacity-90"
                        title={statusInlineHintTitle}
                      >
                        • {statusInlineHint}
                      </span>
                    </p>
                  </div>
                </div>
                <span
                  className={`text-lg font-bold ${getStatusPanelTextClass(statusTone)}`}
                  aria-hidden
                >
                  {showGoodReport ? '▾' : '▸'}
                </span>
              </div>
            </button>
          ) : (
            <div className="flex items-center gap-3">
              <span
                aria-hidden
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-black ${getStatusIconWrapClass(statusTone)}`}
              >
                {getStatusSymbol(statusTone)}
              </span>
              <div>
                <p
                  className={`text-[11px] font-semibold uppercase tracking-wide ${getStatusPanelTextClass(statusTone)}`}
                >
                  {statusPanelTitle}
                </p>
                <p
                  className={`mt-0.5 text-sm font-extrabold leading-tight ${getStatusPanelTextClass(statusTone)}`}
                >
                  {statusLabel}
                  <span
                    className="ml-1.5 text-xs font-semibold opacity-90"
                    title={statusInlineHintTitle}
                  >
                    • {statusInlineHint}
                  </span>
                </p>
              </div>
            </div>
          )}
          {status === 'GOOD' && showGoodReport ? (
            <div
              className={`mt-2 border-t pt-2 ${
                isLatestReadingStale
                  ? 'border-amber-200/80 dark:border-amber-300/30'
                  : 'border-emerald-200/80 dark:border-teal-300/30'
              }`}
            >
              {fullReportLink}
            </div>
          ) : null}
        </div>
      )}
      {placeAddress && mapsAddressUrl ? (
        <a
          href={mapsAddressUrl}
          target="_blank"
          rel="noopener noreferrer nofollow external"
          referrerPolicy="no-referrer"
          aria-label={openAddressLabel}
          className="mt-3 inline-flex max-w-full items-start gap-1.5 text-sm text-accent underline decoration-dotted underline-offset-2 hover:text-emerald-700 dark:hover:text-teal-200"
        >
          <span className="text-left text-slate-700 dark:text-slate-300">{placeAddress}</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent"
          >
            <path d="M7 4h9v9h-2V7.41l-8.29 8.3-1.42-1.42L12.59 6H7V4Z" fill="currentColor" />
          </svg>
        </a>
      ) : (
        <p className="mt-3 text-sm text-slate-700 dark:text-slate-300">{missingAddressText}</p>
      )}
      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        {latestSampleLabel}{' '}
        {place.latestReading && exactSampledAtIso && relativeSampledAt ? (
          <span className="relative inline-flex items-center">
            <button
              type="button"
              title={exactSampledAtIso}
              onClick={() => setShowExactSampledAt((value) => !value)}
              className="underline decoration-dotted underline-offset-2 hover:text-accent dark:hover:text-teal-200"
            >
              <time dateTime={exactSampledAtIso}>{relativeSampledAt}</time>
            </button>
            {showExactSampledAt ? (
              <span className="pointer-events-none absolute left-0 top-full z-30 mt-1 whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 shadow-sm dark:bg-slate-800 dark:text-slate-200">
                {exactSampledAtIso}
              </span>
            ) : null}
          </span>
        ) : (
          '—'
        )}
      </p>
    </article>
  );
};
