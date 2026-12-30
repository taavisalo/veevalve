BEGIN;
ALTER TABLE "Place" ADD COLUMN "ktiName" TEXT, ADD COLUMN "facilityName" TEXT;
ALTER TABLE "SourceSyncState" ADD COLUMN "scope" TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX "SourceSyncState_fileKind_year_scope_key" ON "SourceSyncState"("fileKind", "year", "scope");
DROP INDEX "SourceSyncState_fileKind_year_key";
COMMIT;
