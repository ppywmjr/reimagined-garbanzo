-- Drip release support: daily video releases with cohort-based scheduling.
-- See project-planning/video-drip-release/PLAN.md for the design.

-- CreateEnum
CREATE TYPE "ReleaseMode" AS ENUM ('instant', 'daily_drip');

-- CreateEnum
CREATE TYPE "CohortMode" AS ENUM ('fixed_date', 'purchase_date');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('sent', 'failed');

-- AlterTable: plans carry the release behaviour + cohort configuration
ALTER TABLE "plans" ADD COLUMN     "release_mode" "ReleaseMode" NOT NULL DEFAULT 'instant',
ADD COLUMN     "cohort_mode" "CohortMode",
ADD COLUMN     "cohort_start_date" TIMESTAMP(3) WITH TIME ZONE;

-- AlterTable: courses declare daily-drip mode and how many daily slots they have
ALTER TABLE "courses" ADD COLUMN     "release_mode" "ReleaseMode" NOT NULL DEFAULT 'instant',
ADD COLUMN     "video_release_day_count" INTEGER;

-- AlterTable: subscriptions get their cohort stamped once at fulfilment
ALTER TABLE "subscriptions" ADD COLUMN     "cohort_start_date" TIMESTAMP(3) WITH TIME ZONE;

-- CreateTable: idempotent log of daily release emails
CREATE TABLE "release_emails" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "subscription_id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "day_index" INTEGER NOT NULL,
    "status" "EmailStatus" NOT NULL DEFAULT 'sent',
    "sent_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(),

    CONSTRAINT "release_emails_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "release_emails_subscription_id_video_id_key" ON "release_emails" ("subscription_id", "video_id");

-- CreateIndex
CREATE INDEX "release_emails_course_id_idx" ON "release_emails" ("course_id");

-- AddForeignKey
ALTER TABLE "release_emails" ADD CONSTRAINT "release_emails_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "release_emails" ADD CONSTRAINT "release_emails_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "release_emails" ADD CONSTRAINT "release_emails_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;