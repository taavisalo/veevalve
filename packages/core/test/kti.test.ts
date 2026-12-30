import { describe, expect, it } from 'vitest';
import {
  parseKtiProtocolPage,
  ktiPoolAliases,
  parseKtiPage,
  parseKtiLocations,
  joinKtiRegister,
} from '../src/quality/kti';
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
      joinKtiRegister(
        [{ ...parsed, totalElements: 2, places: [...parsed.places, ...parsed.places] }],
        new Map(),
      ),
    ).toThrow();
    expect(() => parseKtiLocations('<html>error</html>', 'POOL')).toThrow();
  });
});

describe('KTI display names and aliases', () => {
  it.each([
    ['45915597-6567-49e3-9373-25d14964d58a', 'MyFitness Ülemiste City massaažibassein'],
    ['3ddd117a-8745-48a5-892c-ee51f2d3fa01', 'MyFitness Ülemiste City lastebassein'],
    ['69093130-9ef9-4346-930c-2ed2a3e504f2', 'MyFitness Ülemiste City suur bassein'],
    ['34041279-fcc4-4c8e-9b2d-0b60c8789519', 'Kose Spordimaja massaažibassein'],
  ])('keeps the display correction for %s across source changes', (key, displayName) => {
    for (const name of ['massaa?ibassein', 'Updated source name']) {
      const row = { ...pool, id: key, name, relatedSwimmingPool: { id: parent, name: 'Venue ' } };
      expect(parseKtiPage(page(row), 'POOL', 1).places[0]).toMatchObject({
        name,
        displayName,
        facilityName: 'Venue',
      });
      expect(parseKtiPage(page({ ...row, id }), 'POOL', 1).places[0]?.displayName).toBeUndefined();
    }
  });

  it.each([
    ['POOL', 'c54186d2-cd59-4c2f-a8e5-7a90a25b79c6', 'Hedon Spa massaažibassein'],
    ['POOL', '685201ce-3a29-4df5-85a1-6e808d8dc903', 'Mövenpick Hotel Tallinn Jaapani vann'],
    ['BEACH', '6c3abcdf-03da-4c5d-baf5-32a595e2b386', 'Saadjärve Kukulinna supluskoht'],
  ] as const)(
    'applies the reviewed %s name only to the matching record and register',
    (type, key, expected) => {
      for (const register of ['POOL', 'BEACH'] as const) {
        const row = {
          ...pool,
          id: key,
          name: 'Original',
          facilityType: register === 'POOL' ? 'POOL' : 'SWIMMING_PLACE',
        };
        const [place] = parseKtiPage(page(row), register, 1).places;
        expect(place?.name).toBe('Original');
        expect(place?.displayName).toBe(register === type ? expected : undefined);
      }
    },
  );

  it('leaves the ambiguous Meriton whirlpool and Holstre lake unchanged', () => {
    const whirlpool = {
      ...pool,
      id: '4095f6ba-7920-4d30-ab4a-1df0a948fce9',
      name: 'väike mullivann',
    };
    const lake = {
      ...pool,
      facilityType: 'SWIMMING_PLACE',
      id: '7ab5f842-5c36-48d9-9d5a-e7fa93dc8d09',
      name: 'Holstre järv',
    };
    expect(parseKtiPage(page(whirlpool), 'POOL', 1).places[0]?.displayName).toBeUndefined();
    expect(parseKtiPage(page(lake), 'BEACH', 1).places[0]?.displayName).toBeUndefined();
  });

  it('only indexes distinct pool-specific labels from complete reports', () => {
    const report = (poolId: string, ...samplingPointNames: string[]) => ({
      swimmingPool: { id: parent, poolSystem: { pool: { id: poolId } } },
      samplingPointNames,
    });
    const body = JSON.stringify({
      testProtocols: [
        report(id, 'Aura  bassein', 'Aura bassein', 'WC kraan', 'Toitevesi', 'Shared'),
        report(parent, 'shared', 'Suur bassein'),
      ],
      page: 1,
      totalPages: 1,
      totalElements: 2,
    });
    const parsed = parseKtiProtocolPage(body, parent, 1);
    expect(ktiPoolAliases([parsed])).toEqual([
      { id, name: 'Aura bassein' },
      { id: parent, name: 'Suur bassein' },
    ]);
    expect(() => parseKtiProtocolPage(body, id, 1)).toThrow();
    expect(() => ktiPoolAliases([{ ...parsed, totalPages: 2 }])).toThrow();
    expect(() => ktiPoolAliases([{ ...parsed, totalElements: 3 }])).toThrow();
  });

  it('reads beach point names without replacing the registered beach name', () => {
    const xml =
      '<SwimmingPlaces><SwimmingPlace><Id>' +
      id +
      '</Id><RelatedSamplingPoints><SamplingPoint><Name>Muul</Name></SamplingPoint></RelatedSamplingPoints></SwimmingPlace></SwimmingPlaces>';
    expect(parseKtiLocations(xml, 'BEACH').get(id)?.samplingPoints).toEqual(['Muul']);
  });
});
