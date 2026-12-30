import { XMLParser } from 'fast-xml-parser';
import type { PlaceType, QualityStatus } from '../types';
import type { Lest97Coordinate } from '../geo/lest97';

export interface KtiLocation {
  address?: string;
  coordinate?: Lest97Coordinate;
}

export interface KtiPlace extends KtiLocation {
  id: string;
  name: string;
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
      locations.set(uuid(facility.Id), location);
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
    };
  });
}
