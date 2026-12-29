interface PlaceFetchPolicy {
  cacheMode: RequestCache;
  revalidateSeconds?: number;
}

export const LIVE_PLACE_REVALIDATE_SECONDS = 30;

export const shouldRevalidateInitialPlaces = (
  generatedAtIso: string,
  referenceTimeMs = Date.now(),
): boolean => {
  const generatedAtMs = new Date(generatedAtIso).getTime();
  if (!Number.isFinite(generatedAtMs)) {
    return true;
  }

  return referenceTimeMs - generatedAtMs >= LIVE_PLACE_REVALIDATE_SECONDS * 1_000;
};

// The API already controls shared caching. A second Next.js cache can serve
// stale results with a fresh page timestamp, suppressing client revalidation.
export const getPlacesFetchPolicy = (): PlaceFetchPolicy => ({ cacheMode: 'no-store' });
export const getFavoritePlacesFetchPolicy = getPlacesFetchPolicy;
export const getPlaceMetricsFetchPolicy = getPlacesFetchPolicy;
