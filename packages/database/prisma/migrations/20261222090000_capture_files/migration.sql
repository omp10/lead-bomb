-- Enquiries from the WhatsApp button and the referral form
ALTER TYPE "EnquirySource" ADD VALUE 'WHATSAPP';
ALTER TYPE "EnquirySource" ADD VALUE 'REFERRAL';
-- Uploaded demo files
ALTER TABLE "DemoAsset" ADD COLUMN "fileKey" TEXT, ADD COLUMN "fileName" TEXT;
