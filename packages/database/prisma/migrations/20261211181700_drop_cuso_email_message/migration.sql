-- ADR 0094: Resend keeps Cuso's emails, so Core's copy goes. Core stopped
-- writing it in SOKD-735, and production never had a row: Cuso email is off
-- there. Dropping it locks the two tables its foreign keys point at.
SET lock_timeout = '5s';

-- DropTable
DROP TABLE "cuso_email_message";

-- DropEnum
DROP TYPE "CusoEmailDirection";

-- DropEnum
DROP TYPE "CusoEmailAuthVerdict";

-- DropEnum
DROP TYPE "CusoEmailMessageStatus";

RESET lock_timeout;
