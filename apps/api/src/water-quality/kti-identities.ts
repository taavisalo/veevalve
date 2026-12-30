// Verified VTI identifiers for renamed facilities and ambiguous names at cutover.
// Used only for the initial link. After that, the KTI UUID is authoritative.
const legacyIds: Record<string, string> = {
  '4f337853-95bb-4bb4-a421-12249ab8d4e1': '965', // Babyfloat beebispaa bassein
  'eb45498a-2f88-49cd-911c-21371b75559f': '156', // Tervise Vabaajakekuse Jaapani vann
  'a5a7e48e-8844-409a-98a5-5afde8719f12': '153', // Tervise Vabaajakekuse lastebassein
  '0264093c-f6b5-4e63-86b6-2ed0c2e57d75': '154', // Tervise Vabaajakekuse 25 m bassein
  '5c6e10ed-d1b8-450d-9de2-73f5462bf6b0': '930', // Tervikumi hoone ravivõimlemise bassein
  '11f32cb0-1010-462e-88fc-61eb35ec7a47': '134', // Iidla Põhikooli Puru tee õppekoha ujumisbassein
  'b280244d-21ab-4b9d-a4cd-038611ee18cb': '807', // Väikelaste bassein
  '8001520b-d8d5-4caf-8aa7-aad10557fdca': '358', // Tervise Paradiisi VIP-massaažibassein
  '2776040d-4032-4daa-a66a-007eaf290e0e': '484', // Saunakeskuse kuumavann
  '9c49ce09-dfe7-404f-aec3-288b457d1dca': '88', // Spordibassein
  'ecc9f2a9-0dee-4220-8f52-7f730d4d7182': '89', // Veekeskuse õppebassein ühtses süsteemis saunakeskuse mullivanniga
  '90025cd1-aca5-45cc-b4b3-3eaf1639b171': '91', // Veepargi bassein (lõbustusbassein)
  'e2400dcc-5aec-40a9-95a5-837b43f66caa': '209', // Narva lasteaia Sipsik basseini süsteem
  '1b673e65-77a9-4250-82ad-778aec866bd4': '569', // Rakendusliku Massaazi- ja Teraapiakooli bassein
  '27419aa4-9008-4278-ab1b-37a66ce6ee48': '968', // Narva Spordikooli Energia Tallinna mnt sauna bassein
  '02af4543-497b-44ba-af9a-04a18de6d636': '760', // ASA SPA Mullivann
  '45915597-6567-49e3-9373-25d14964d58a': '539', // Ülemiste City massaa?ibassein
  '65b273ce-b824-479e-84a1-82084ebab69b': '202', // Hotelli Laagna veepargi lastevanni süsteem
  '9a7fd4b4-9496-4ef4-b656-756f544c5f12': '201', // Hotelli Laagna veepargi suurvanni süsteem
  '36cb170a-1b99-46b3-b7e0-051e4f992214': '573', // JFAtrust OÜ ujula Lasnamäe Tervisemajas
  'd50a74ae-7322-4ce8-94b9-9c82c5b919d9': '928', // lõõgastusbassein
  '79c5eedc-e56b-4221-a130-12a7bf36e2c8': '724', // Tallinna Muusika- ja Balletikooli bassein
  'c2e86d3e-1c07-4755-a99d-250e343df3db': '87', // m/l Victoria 1 mullivann
  'fea495bc-affc-4fe3-a59b-5f1523867ee3': '366', // Estonia Termid massaažibassein
  '34041279-fcc4-4c8e-9b2d-0b60c8789519': '568', // Kose Spordimaja massaa?ibassein
  '4bb286de-148c-4856-b6d4-8c29b08ca607': '218', // Sillamäe L/a Rukkilill bassein
  '4063f74d-8078-4a12-a9d6-14fa8a3de58f': '155', // Tervise Vabaajakekuse massaažibassein
  '81a005d1-c164-4976-8372-64789889bb7a': '181', // Palojärve (Ihamaru) supluskoht
};

const key = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

interface Identity {
  id: string;
  externalId: string;
  nameEt: string;
  ktiId: string | null;
}

// Only compare records of the same type. Never infer identity by distance or fuzzy name.
export function matchKtiPlaces<T extends Identity>(
  old: T[],
  incoming: { id: string; name: string }[],
) {
  const byId = new Map(old.map((p) => [p.ktiId, p]));
  const matches = new Map<string, T>();
  const unlinked = old.some((p) => p.ktiId) ? [] : old;
  const names = new Map<string, number>();
  for (const row of incoming) names.set(key(row.name), (names.get(key(row.name)) ?? 0) + 1);
  const claimed = new Set<string>();
  for (const row of incoming) {
    const alias = legacyIds[row.id];
    const candidates = unlinked.filter((p) =>
      alias
        ? p.externalId === alias
        : names.get(key(row.name)) === 1 && key(p.nameEt) === key(row.name),
    );
    const place = byId.get(row.id) ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (!place) continue;
    if (claimed.has(place.id)) throw new Error('Ambiguous KTI place identity');
    claimed.add(place.id);
    matches.set(row.id, place);
  }
  return matches;
}
