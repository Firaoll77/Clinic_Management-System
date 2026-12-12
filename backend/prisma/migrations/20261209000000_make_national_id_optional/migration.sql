-- A national ID is not mandatory for walk-in patients.
ALTER TABLE "patients" ALTER COLUMN "national_id" DROP NOT NULL;

-- Normalize legacy empty strings. Postgres unique indexes allow multiple
-- NULLs, so this removes the collision between patients without an ID.
UPDATE "patients" SET "national_id" = NULL WHERE "national_id" = '';
