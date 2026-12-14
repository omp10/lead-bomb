-- CreateEnum
CREATE TYPE "TeachStatus" AS ENUM ('OPEN', 'ANSWERED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "ExampleStatus" AS ENUM ('SUGGESTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VariantStatus" AS ENUM ('ACTIVE', 'WINNER', 'RETIRED');

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "openerVariantId" TEXT;

-- CreateTable
CREATE TABLE "TeachQuestion" (
    "id" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "questionKey" TEXT NOT NULL,
    "timesAsked" INTEGER NOT NULL DEFAULT 1,
    "leadId" TEXT,
    "conversationId" TEXT,
    "agentKey" TEXT,
    "status" "TeachStatus" NOT NULL DEFAULT 'OPEN',
    "answer" TEXT,
    "knowledgeDocumentId" TEXT,
    "answeredById" TEXT,
    "answeredAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "TeachQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationExample" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "agentId" TEXT,
    "city" TEXT,
    "country" TEXT,
    "transcript" TEXT NOT NULL,
    "note" TEXT,
    "status" "ExampleStatus" NOT NULL DEFAULT 'SUGGESTED',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationExample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpenerVariant" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "segment" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "status" "VariantStatus" NOT NULL DEFAULT 'ACTIVE',
    "origin" TEXT NOT NULL,
    "decidedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OpenerVariant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeachQuestion_status_updatedAt_idx" ON "TeachQuestion"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "TeachQuestion_questionKey_idx" ON "TeachQuestion"("questionKey");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationExample_conversationId_key" ON "ConversationExample"("conversationId");

-- CreateIndex
CREATE INDEX "ConversationExample_status_agentId_idx" ON "ConversationExample"("status", "agentId");

-- CreateIndex
CREATE INDEX "OpenerVariant_agentId_segment_status_idx" ON "OpenerVariant"("agentId", "segment", "status");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_openerVariantId_fkey" FOREIGN KEY ("openerVariantId") REFERENCES "OpenerVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeachQuestion" ADD CONSTRAINT "TeachQuestion_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationExample" ADD CONSTRAINT "ConversationExample_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SalesAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpenerVariant" ADD CONSTRAINT "OpenerVariant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SalesAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

