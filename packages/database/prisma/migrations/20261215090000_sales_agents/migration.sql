◇ injected env (30) from ..\..\.env // tip: ⌘ multiple files { path: ['.env.local', '.env'] }
-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "agentId" TEXT;

-- CreateTable
CREATE TABLE "SalesAgent" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "enabledIndia" BOOLEAN NOT NULL DEFAULT true,
    "enabledInternational" BOOLEAN NOT NULL DEFAULT false,
    "targetProfile" TEXT NOT NULL,
    "industries" TEXT[],
    "searchQueries" TEXT[],
    "buyingSignals" TEXT[],
    "disqualifiers" TEXT[],
    "openingAngle" TEXT NOT NULL,
    "painPoints" TEXT[],
    "qualifyingQuestions" TEXT[],
    "objections" TEXT[],
    "tone" TEXT,
    "offeringSlugs" TEXT[],
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "SalesAgent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SalesAgent_key_key" ON "SalesAgent"("key");

-- CreateIndex
CREATE INDEX "Campaign_agentId_idx" ON "Campaign"("agentId");

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SalesAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

