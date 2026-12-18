-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "is_free" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "courses" ADD COLUMN     "teaser_video_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "courses_teaser_video_id_key" ON "courses"("teaser_video_id");

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_teaser_video_id_fkey" FOREIGN KEY ("teaser_video_id") REFERENCES "videos"("id") ON DELETE SET NULL ON UPDATE CASCADE;