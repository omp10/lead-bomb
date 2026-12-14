-- CreateEnum
CREATE TYPE "EnquirySource" AS ENUM ('INDIAMART', 'JUSTDIAL', 'SULEKHA', 'WEBSITE', 'WEBHOOK', 'EMAIL', 'MANUAL');

-- CreateEnum
CREATE TYPE "EnquiryStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'DUPLICATE', 'IGNORED', 'FAILED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DiscoverySource" ADD VALUE 'INDIAMART';
ALTER TYPE "DiscoverySource" ADD VALUE 'JUSTDIAL';
ALTER TYPE "DiscoverySource" ADD VALUE 'SULEKHA';
ALTER TYPE "DiscoverySource" ADD VALUE 'INSTAGRAM';

-- CreateTable
CREATE TABLE "Enquiry" (
    "id" TEXT NOT NULL,
    "source" "EnquirySource" NOT NULL,
    "externalId" TEXT,
    "raw" JSONB NOT NULL,
    "name" TEXT,
    "company" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT,
    "product" TEXT,
    "message" TEXT,
    "agentKey" TEXT,
    "status" "EnquiryStatus" NOT NULL DEFAULT 'RECEIVED',
    "error" TEXT,
    "leadId" TEXT,
    "receivedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Enquiry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Enquiry_status_createdAt_idx" ON "Enquiry"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Enquiry_leadId_idx" ON "Enquiry"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "Enquiry_source_externalId_key" ON "Enquiry"("source", "externalId");

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

