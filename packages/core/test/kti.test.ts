import { describe, expect, it } from 'vitest';
import { parseKtiPage, parseKtiLocations, joinKtiRegister } from '../src/quality/kti';
import { isKtiReportUrl } from '../src/places/place-api';

const id = '11111111-1111-1111-1111-111111111111';
const parent = '22222222-2222-2222-2222-222222222222';
const protocol = {
  lastSamplingTime: '2026-12-22T12:08:00+02:00',
  lastAssessment: 'VIOLATES',
  lastPublicComment: 'pH',
};
const pool = {
  id,
  facilityType: 'POOL',
  name: 'Pool',
  relatedSwimmingPool: { id: parent },
  testProtocol: protocol,
};
const page = (row: unknown) =>
  JSON.stringify({ facilities: [row], page: 1, totalPages: 1, totalElements: 1 });

describe('KTI public registers', () => {
  it('joins individual pools to parent coordinates and uses the protocol time and public report', () => {
    const locations = parseKtiLocations(
      `<SwimmingPools><SwimmingPool><Coordinates><Coordinate><X>6588179</X><Y>536959</Y></Coordinate></Coordinates><PoolSystems><PoolSystem><LastQualityAssessmentDate>2026-12-24</LastQualityAssessmentDate><Pools><Pool><Id>${id}</Id></Pool></Pools></PoolSystem></PoolSystems></SwimmingPool></SwimmingPools>`,
      'POOL',
    );
    const [place] = joinKtiRegister([parseKtiPage(page(pool), 'POOL', 1)], locations);
    expect(place?.coordinate).toEqual({ x: 6588179, y: 536959 });
    expect(place?.reading).toMatchObject({
      sampledAt: new Date('2026-12-22T10:08:00Z'),
      status: 'BAD',
      comment: 'pH',
    });
    expect(place?.sourceUrl).toBe(
      'https://kti.tehik.ee/valdkonnad/keskkonnatervis/basseinivesi/' + parent,
    );
    expect(isKtiReportUrl(place?.sourceUrl)).toBe(true);
    expect(isKtiReportUrl('https://kti.tehik.ee.evil.test/')).toBe(false);
  });
  it('does not use beach classification as a sample or infer an assessment for missing tests', () => {
    const beach = {
      id,
      facilityType: 'SWIMMING_PLACE',
      name: 'Rand',
      swimmingPlaceQualityClass: { lastQualityClass: 'POOR' },
      testProtocol: null,
    };
    expect(parseKtiPage(page(beach), 'BEACH', 1).places[0]?.reading).toBeUndefined();
    const parsed = parseKtiPage(
      page({ ...beach, testProtocol: { ...protocol, lastAssessment: 'COMPLIES' } }),
      'BEACH',
      1,
    );
    const locations = parseKtiLocations(
      `<SwimmingPlaces><SwimmingPlace><Id>${id}</Id><Address>Test vald</Address></SwimmingPlace></SwimmingPlaces>`,
      'BEACH',
    );
    expect(joinKtiRegister([parsed], locations)[0]).toMatchObject({
      address: 'Test vald',
      reading: { status: 'GOOD' },
    });
    expect(
      parseKtiPage(
        page({ ...beach, testProtocol: { ...protocol, lastAssessment: 'OTHER' } }),
        'BEACH',
        1,
      ).places[0]?.reading?.status,
    ).toBe('UNKNOWN');
  });
  it('rejects malformed, truncated and duplicated pages', () => {
    const parsed = parseKtiPage(page(pool), 'POOL', 1);
    expect(() => parseKtiPage(page(pool), 'POOL', 2)).toThrow();
    expect(() =>
      parseKtiPage(page({ ...pool, testProtocol: { lastSamplingTime: 'bad' } }), 'POOL', 1),
    ).toThrow();
    expect(() => joinKtiRegister([{ ...parsed, totalPages: 2 }], new Map())).toThrow();
    expect(() =>
      joinKtiRegister([{ ...parsed, totalElements: 2, places: [...parsed.places, ...parsed.places] }], new Map()),
    ).toThrow();
    expect(() => parseKtiLocations('<html>error</html>', 'POOL')).toThrow();
  });
});
