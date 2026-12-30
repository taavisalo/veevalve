import { randomUUID } from 'node:crypto';
import { Prisma, type PlaceType, type QualityStatus } from '@prisma/client';
import { lest97ToWgs84, type KtiPlace } from '@veevalve/core';
import type { PrismaService } from '../prisma/prisma.service';
import { matchKtiPlaces } from './kti-identities';

interface Transition {
  placeId: string;
  name: string;
  previous: QualityStatus;
  current: QualityStatus;
}

function municipality(address?: string) {
  const parts = address
    ?.split(',')
    .map((p) => p.trim())
    .reverse();
  return (
    parts?.find((part) => / vald$| linn$|linnaosa$|^Tallinn$/i.test(part)) ??
    parts?.[0] ??
    'Teadmata'
  );
}

function reason(status: QualityStatus, locale: 'et' | 'en') {
  if (status === 'UNKNOWN') return locale === 'et' ? 'Teadmata' : 'Unknown';
  return locale === 'et'
    ? status === 'GOOD'
      ? 'Vastab nõuetele'
      : 'Ei vasta nõuetele'
    : status === 'GOOD'
      ? 'Compliant'
      : 'Non-compliant';
}

export async function importKtiRegister(prisma: PrismaService, type: PlaceType, rows: KtiPlace[]) {
  return prisma.$transaction(
    async (tx) => {
      // Serialize publication across serverless instances. Keep network I/O outside the transaction.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${'veevalve-kti-' + type}))`;
      const previous = await tx.place.findMany({
        where: { type },
        select: {
          id: true,
          ktiId: true,
          externalId: true,
          nameEt: true,
          latestStatus: { select: { status: true, sampledAt: true } },
        },
      });
      const matches = matchKtiPlaces(previous, rows);
      const known = previous.filter((p) => p.ktiId);
      const previousRatings = previous.filter((p) => p.latestStatus).length;
      const rated = rows.filter((row) => row.reading);
      if (
        !rated.length ||
        rows.length < known.length * 0.8 ||
        rated.length < previousRatings * 0.8
      ) {
        throw new Error('Unexpected drop in KTI register coverage');
      }

      const places = rows.map((row) => {
        const linked = matches.get(row.id);
        const id = linked?.id ?? randomUUID().replaceAll('-', '');
        const geo = row.coordinate && lest97ToWgs84(row.coordinate);
        return {
          id,
          ktiId: row.id,
          name: row.displayName ?? row.name,
          ktiName: row.name,
          facilityName: row.facilityName,
          address: row.address,
          municipality: municipality(row.address),
          url: row.sourceUrl,
          x: row.coordinate?.x,
          y: row.coordinate?.y,
          latitude: geo?.latitude,
          longitude: geo?.longitude,
        };
      });
      // Keep the original Place.id, externalId and externalKey on linked VTI records.
      await tx.$executeRaw`
    INSERT INTO "Place" AS p (id,"ktiId","externalId","externalKey",type,"nameEt","nameEn","ktiName","facilityName",municipality,"addressEt","addressEn","sourceUrl","coordinateX","coordinateY",latitude,longitude,"updatedAt")
    SELECT id,"ktiId","ktiId",${type + ':'} || "ktiId",${type}::"PlaceType",name,name,"ktiName","facilityName",municipality,address,address,url,x,y,latitude,longitude,now()
    FROM jsonb_to_recordset(${JSON.stringify(places)}::jsonb) AS r(id text,"ktiId" text,name text,"ktiName" text,"facilityName" text,municipality text,address text,url text,x float8,y float8,latitude float8,longitude float8)
    ON CONFLICT (id) DO UPDATE SET "ktiId"=EXCLUDED."ktiId","nameEt"=EXCLUDED."nameEt","nameEn"=EXCLUDED."nameEn",
      "ktiName"=EXCLUDED."ktiName","facilityName"=EXCLUDED."facilityName",
      "addressEt"=COALESCE(EXCLUDED."addressEt",p."addressEt"), "addressEn"=COALESCE(EXCLUDED."addressEn",p."addressEn"),
      municipality=CASE WHEN EXCLUDED."addressEt" IS NULL THEN p.municipality ELSE EXCLUDED.municipality END,
      "coordinateX"=COALESCE(EXCLUDED."coordinateX",p."coordinateX"),"coordinateY"=COALESCE(EXCLUDED."coordinateY",p."coordinateY"),
      latitude=COALESCE(EXCLUDED.latitude,p.latitude),longitude=COALESCE(EXCLUDED.longitude,p.longitude),
      "sourceUrl"=EXCLUDED."sourceUrl","updatedAt"=now()
  `;
      const ids = new Map(places.map((p) => [p.ktiId, p.id]));
      // Only current register entries can appear in searches without an assessment.
      await tx.place.updateMany({
        where: { type, ktiName: { not: null }, id: { notIn: places.map((p) => p.id) } },
        data: { ktiName: null },
      });
      if (type === 'BEACH') {
        await replaceKtiPoints(
          tx,
          [...ids.values()],
          rows.flatMap((row) =>
            (row.samplingPoints ?? []).map((name) => ({ placeId: ids.get(row.id)!, name })),
          ),
        );
      }
      const transitions: Transition[] = [];
      const samples = rows.flatMap((row) => {
        const reading = row.reading;
        if (!reading) return [];
        const placeId = ids.get(row.id)!;
        const before = matches.get(row.id);
        // Establish a baseline on migration to avoid sending alerts for historical tests.
        if (
          before?.ktiId &&
          before.latestStatus &&
          before.latestStatus.status !== reading.status &&
          reading.sampledAt >= before.latestStatus.sampledAt
        ) {
          transitions.push({
            placeId,
            name: row.displayName ?? row.name,
            previous: before.latestStatus.status,
            current: reading.status,
          });
        }
        return [
          {
            placeId,
            externalId: `kti:${row.id}:${reading.sampledAt.toISOString()}`,
            sampledAt: reading.sampledAt,
            sourceYear: reading.sampledAt.getUTCFullYear(),
            sourceUrl: row.sourceUrl,
            overallStatus: reading.status,
            overallAssessmentRaw: reading.assessment,
            comment: reading.comment,
            et: reason(reading.status, 'et'),
            en: reason(reading.status, 'en'),
          },
        ];
      });
      const result = await tx.waterQualitySample.createMany({
        data: samples.map(
          ({
            placeId,
            externalId,
            sampledAt,
            sourceYear,
            sourceUrl,
            overallStatus,
            overallAssessmentRaw,
          }) => ({
            source: 'TERVISEAMET_KTI',
            placeId,
            externalId,
            sampledAt,
            sourceYear,
            sourceUrl,
            overallStatus,
            overallAssessmentRaw,
          }),
        ),
        skipDuplicates: true,
      });
      // KTI can correct an assessment without changing the sampling instant.
      const input = Prisma.sql`jsonb_to_recordset(${JSON.stringify(samples)}::jsonb) AS r("placeId" text,"externalId" text,"sourceUrl" text,"overallStatus" text,"overallAssessmentRaw" text,comment text,et text,en text)`;
      await tx.$executeRaw`
   UPDATE "WaterQualitySample" s SET "overallStatus"=r."overallStatus"::"QualityStatus","overallAssessmentRaw"=r."overallAssessmentRaw","sourceUrl"=r."sourceUrl","updatedAt"=now()
   FROM ${input} WHERE s."placeId"=r."placeId" AND s."externalId"=r."externalId"
    AND (s."overallStatus"::text,s."overallAssessmentRaw",s."sourceUrl") IS DISTINCT FROM (r."overallStatus",r."overallAssessmentRaw",r."sourceUrl")
  `;
      // The public registry supplies a protocol summary, without individual lab indicator rows.
      const joined = Prisma.sql`FROM "WaterQualitySample" s JOIN ${input} ON s."placeId"=r."placeId" AND s."externalId"=r."externalId"`;
      await tx.$executeRaw`
    INSERT INTO "WaterQualityProtocol" AS protocol (id,"sampleId","protocolOrder","assessmentRaw","assessmentStatus","updatedAt")
    SELECT 'kti:' || s.id,s.id,1,coalesce(r.comment,r.et),s."overallStatus",now() ${joined}
    ON CONFLICT ("sampleId","protocolOrder") DO UPDATE SET "assessmentRaw"=EXCLUDED."assessmentRaw","assessmentStatus"=EXCLUDED."assessmentStatus","updatedAt"=now()
    WHERE (protocol."assessmentRaw",protocol."assessmentStatus") IS DISTINCT FROM (EXCLUDED."assessmentRaw",EXCLUDED."assessmentStatus")
  `;
      // Replace only the derived current-status cache. Historical samples and favorites stay intact.
      await tx.placeLatestStatus.deleteMany({
        where: { place: { type }, placeId: { notIn: samples.map((s) => s.placeId) } },
      });
      await tx.$executeRaw`
   INSERT INTO "PlaceLatestStatus" AS l ("placeId","sampleId","sampledAt",status,"statusRaw","statusReasonEt","statusReasonEn","sourceUrl","changedAt","updatedAt")
   SELECT s."placeId",s.id,s."sampledAt",s."overallStatus",s."overallAssessmentRaw",r.et,r.en,s."sourceUrl",now(),now() ${joined}
   ON CONFLICT ("placeId") DO UPDATE SET "sampleId"=EXCLUDED."sampleId","sampledAt"=EXCLUDED."sampledAt",status=EXCLUDED.status,
    "statusRaw"=EXCLUDED."statusRaw","statusReasonEt"=EXCLUDED."statusReasonEt","statusReasonEn"=EXCLUDED."statusReasonEn","sourceUrl"=EXCLUDED."sourceUrl",
    "changedAt"=CASE WHEN l.status<>EXCLUDED.status THEN now() ELSE l."changedAt" END,"updatedAt"=now()
   WHERE (l."sampleId",l.status,l."statusRaw",l."sourceUrl") IS DISTINCT FROM (EXCLUDED."sampleId",EXCLUDED.status,EXCLUDED."statusRaw",EXCLUDED."sourceUrl")
  `;
      return { inserted: result.count, processed: samples.length, transitions };
    },
    { maxWait: 10000, timeout: 45000 },
  );
}

// KTI protocol labels do not have stable point IDs. Keep this namespace separate
// from historical VTI points, which may be referenced by individual samples.
export async function replaceKtiPoints(
  tx: Prisma.TransactionClient,
  placeIds: string[],
  points: { placeId: string; name: string }[],
) {
  await tx.samplingPoint.deleteMany({
    where: { placeId: { in: placeIds }, externalId: { startsWith: 'kti:point:' } },
  });
  if (points.length)
    await tx.samplingPoint.createMany({
      data: points.map(({ placeId, name }) => ({
        placeId,
        name,
        externalId: 'kti:point:' + name.toLowerCase(),
      })),
      skipDuplicates: true,
    });
}
