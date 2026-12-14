-- CreateEnum
CREATE TYPE "DemoKind" AS ENUM ('PLAY_STORE', 'APP_STORE', 'VIDEO', 'WEB_DEMO', 'BROCHURE', 'PORTFOLIO', 'CASE_STUDY');

-- CreateEnum
CREATE TYPE "DemoDesk" AS ENUM ('ALL', 'INDIA', 'INTERNATIONAL');

-- CreateTable
CREATE TABLE "DemoAsset" (
    "id" TEXT NOT NULL,
    "kind" "DemoKind" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "offeringSlugs" TEXT[],
    "desk" "DemoDesk" NOT NULL DEFAULT 'ALL',
    "clientName" TEXT,
    "industry" TEXT,
    "result" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "DemoAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemoLink" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "conversationId" TEXT,
    "opens" INTEGER NOT NULL DEFAULT 0,
    "firstOpenedAt" TIMESTAMPTZ,
    "lastOpenedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DemoLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectBrief" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "completeness" INTEGER NOT NULL DEFAULT 0,
    "completedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ProjectBrief_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DemoAsset_isActive_idx" ON "DemoAsset"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "DemoLink_token_key" ON "DemoLink"("token");

-- CreateIndex
CREATE INDEX "DemoLink_leadId_idx" ON "DemoLink"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectBrief_leadId_key" ON "ProjectBrief"("leadId");

-- AddForeignKey
ALTER TABLE "DemoLink" ADD CONSTRAINT "DemoLink_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "DemoAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemoLink" ADD CONSTRAINT "DemoLink_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectBrief" ADD CONSTRAINT "ProjectBrief_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

