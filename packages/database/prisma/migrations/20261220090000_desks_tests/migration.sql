-- CreateEnum
CREATE TYPE "TestKind" AS ENUM ('SEND_TIME', 'DEMO');

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "sendTimeVariantId" TEXT;

-- CreateTable
CREATE TABLE "TestVariant" (
    "id" TEXT NOT NULL,
    "kind" "TestKind" NOT NULL,
    "segment" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "status" "VariantStatus" NOT NULL DEFAULT 'ACTIVE',
    "decidedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TestVariant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TestVariant_kind_segment_value_key" ON "TestVariant"("kind", "segment", "value");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_sendTimeVariantId_fkey" FOREIGN KEY ("sendTimeVariantId") REFERENCES "TestVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

