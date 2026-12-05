-- Signup age attestation (LAUNCH-11, #177): when the member confirmed they are at least the minimum
-- age (MINIMUM_AGE in src/lib/legal.ts), and which age that was. Null for accounts created before.
ALTER TABLE "User" ADD COLUMN "ageConfirmedAt" TIMESTAMP(3),
ADD COLUMN "ageConfirmedMinimum" INTEGER;
