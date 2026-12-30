import { XMLParser } from 'fast-xml-parser';
import type { PlaceType, QualityStatus } from '../types';
import type { Lest97Coordinate } from '../geo/lest97';

const poolDisplayNames = new Map([
  ['45915597-6567-49e3-9373-25d14964d58a', 'MyFitness Ülemiste City massaažibassein'],
  ['3ddd117a-8745-48a5-892c-ee51f2d3fa01', 'MyFitness Ülemiste City lastebassein'],
  ['69093130-9ef9-4346-930c-2ed2a3e504f2', 'MyFitness Ülemiste City suur bassein'],
  ['34041279-fcc4-4c8e-9b2d-0b60c8789519', 'Kose Spordimaja massaažibassein'],
]);

export interface KtiLocation {
  samplingPoints?: string[];
  address?: string;
  coordinate?: Lest97Coordinate;
}

export interface KtiPlace extends KtiLocation {
  id: string;
  name: string;
  displayName?: string;
  facilityName?: string;
  facilityId?: string;
  sourceUrl: string;
  reading?: {
    sampledAt: Date;
    status: QualityStatus;
    assessment: string;
    comment?: string;
  };
}

const uuid = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
    throw new Error('Invalid KTI identifier');
  }
  return value;
};

type XmlObject = Record<string, unknown>;
const object = (value: unknown): XmlObject => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid KTI record');
  return value as XmlObject;
};
const list = (value: unknown): XmlObject[] => {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).map(object);
};

const text = (value: unknown) =>
  typeof value === 'string' ? value.trim() || undefined : undefined;

// XML describes the parent facility and its pool systems. The quality register
// is keyed by the individual pool, not its parent or its water treatment system.
export function parseKtiLocations(xml: string, type: PlaceType): Map<string, KtiLocation> {
  const parser = new XMLParser({ parseTagValue: false, processEntities: false });
  if (/<!DOCTYPE/i.test(xml)) throw new Error('Unexpected XML document type');
  const doc = object(parser.parse(xml, true));
  const pools = type === 'POOL';
  const facilities = pools
    ? object(doc.SwimmingPools).SwimmingPool
    : object(doc.SwimmingPlaces).SwimmingPlace;
  const locations = new Map<string, KtiLocation>();
  for (const facility of list(facilities)) {
    const point = list(list(facility.Coordinates)[0]?.Coordinate)[0];
    const x = Number(point?.X);
    const y = Number(point?.Y);
    const location = {
      address: text(facility.Address)?.replaceAll('&amp;', '&'),
      coordinate: x > 6300000 && x < 6700000 && y > 300000 && y < 800000 ? { x, y } : undefined,
    };
    if (!pools) {
      const points = list(list(facility.RelatedSamplingPoints)[0]?.SamplingPoint);
      locations.set(uuid(facility.Id), {
        ...location,
        samplingPoints: points.flatMap((point) => {
          const name = text(point.Name)?.replaceAll('&amp;', '&');
          return name ? [name] : [];
        }),
      });
      continue;
    }
    for (const system of list(list(facility.PoolSystems)[0]?.PoolSystem)) {
      for (const pool of list(list(system.Pools)[0]?.Pool)) locations.set(uuid(pool.Id), location);
    }
  }
  if (!locations.size) throw new Error('Empty KTI location export');
  return locations;
}

export function parseKtiPage(json: string, type: PlaceType, page: number) {
  const data = object(JSON.parse(json));
  const { facilities, totalPages, totalElements } = data;
  if (
    data.page !== page ||
    !Array.isArray(facilities) ||
    !facilities.length ||
    typeof totalPages !== 'number' ||
    !Number.isSafeInteger(totalPages) ||
    totalPages < page ||
    totalPages > 100 ||
    typeof totalElements !== 'number' ||
    !Number.isSafeInteger(totalElements) ||
    totalElements < facilities.length
  ) {
    throw new Error('Invalid KTI pagination or empty register');
  }
  const pools = type === 'POOL';
  const places = facilities.map((item: unknown): KtiPlace => {
    const row = object(item);
    const name = text(row.name);
    if (
      !name ||
      row.facilityType !== (pools ? 'POOL' : 'SWIMMING_PLACE') ||
      !('testProtocol' in row)
    ) {
      throw new Error('Invalid KTI facility');
    }
    const id = uuid(row.id);
    const reportId = pools ? uuid(object(row.relatedSwimmingPool).id) : id;
    const section = pools ? 'basseinivesi' : 'suplusvesi';
    const place: KtiPlace = {
      id,
      name,
      displayName: pools ? poolDisplayNames.get(id) : undefined,
      facilityId: pools ? reportId : undefined,
      facilityName: pools ? text(object(row.relatedSwimmingPool).name) : undefined,
      address: text(row.address),
      sourceUrl: `https://kti.tehik.ee/valdkonnad/keskkonnatervis/${section}/${reportId}`,
    };
    if (row.testProtocol === null) return place;
    const protocol = object(row.testProtocol);
    const time = text(protocol.lastSamplingTime);
    const assessment = text(protocol.lastAssessment);
    if (!time || !/(Z|[+-]\d\d:\d\d)$/.test(time) || !Number.isFinite(Date.parse(time)))
      throw new Error('Invalid KTI sample timestamp');
    place.reading = {
      sampledAt: new Date(time),
      status: assessment === 'COMPLIES' ? 'GOOD' : assessment === 'VIOLATES' ? 'BAD' : 'UNKNOWN',
      assessment: assessment ?? 'UNKNOWN',
      comment: text(protocol.lastPublicComment),
    };
    return place;
  });
  return { places, totalPages, totalElements };
}

export function joinKtiRegister(
  pages: ReturnType<typeof parseKtiPage>[],
  locations: Map<string, KtiLocation>,
) {
  const first = pages[0];
  const places = pages.flatMap((page) => page.places);
  if (
    !first ||
    pages.length !== first.totalPages ||
    pages.some(
      (p) => p.totalElements !== first.totalElements || p.totalPages !== first.totalPages,
    ) ||
    places.length !== first.totalElements ||
    new Set(places.map((p) => p.id)).size !== places.length ||
    !places.some((p) => p.reading)
  ) {
    throw new Error('Incomplete or inconsistent KTI register');
  }
  return places.map((place) => {
    const location = locations.get(place.id);
    return {
      ...place,
      address: place.address ?? location?.address,
      coordinate: location?.coordinate,
      samplingPoints: location?.samplingPoints,
    };
  });
}

// A protocol may also list the supply water, a tap or a shower shared by multiple pools.
export function parseKtiProtocolPage(body: string, facilityId: string, page: number) {
  const data = object(JSON.parse(body));
  const { testProtocols, totalPages, totalElements } = data;
  if (
    !Array.isArray(testProtocols) ||
    data.page !== page ||
    typeof totalElements !== 'number' ||
    !Number.isSafeInteger(totalElements) ||
    totalElements < testProtocols.length ||
    typeof totalPages !== 'number' ||
    !Number.isSafeInteger(totalPages) ||
    totalPages > 100 ||
    totalPages < (totalElements === 0 ? 0 : page) ||
    (totalElements > 0 && !testProtocols.length)
  )
    throw new Error('Invalid KTI protocol page');
  const points = testProtocols.flatMap((item: unknown) => {
    const protocol = object(item);
    const facility = object(protocol.swimmingPool);
    if (uuid(facility.id) !== facilityId || !Array.isArray(protocol.samplingPointNames))
      throw new Error('Unexpected KTI sampling point');
    const pool = object(facility.poolSystem).pool;
    if (!pool) return [];
    const id = uuid(object(pool).id);
    return protocol.samplingPointNames.flatMap((label: unknown) => {
      const name = text(label)?.normalize('NFC').replace(/\s+/gu, ' ');
      return name && !/kraan|toitevesi|duš|\bwc\b|\?|�/iu.test(name) ? [{ id, name }] : [];
    });
  });
  return { points, totalPages, totalElements, count: testProtocols.length };
}

export function ktiPoolAliases(pages: ReturnType<typeof parseKtiProtocolPage>[]) {
  const first = pages[0];
  if (
    !first ||
    Math.max(1, first.totalPages) !== pages.length ||
    pages.some(
      (p) => p.totalElements !== first.totalElements || p.totalPages !== first.totalPages,
    ) ||
    pages.reduce((n, p) => n + p.count, 0) !== first.totalElements
  )
    throw new Error('Incomplete KTI protocol history');
  const unique = new Map<string, { id: string; name: string } | null>();
  for (const point of pages.flatMap((p) => p.points)) {
    const key = point.name.toLowerCase();
    if (!unique.has(key)) unique.set(key, point);
    else if (unique.get(key)?.id !== point.id) unique.set(key, null);
  }
  return [...unique.values()]
    .filter((point) => point !== null)
    .sort((a, b) => a.name.localeCompare(b.name, 'et'));
}
