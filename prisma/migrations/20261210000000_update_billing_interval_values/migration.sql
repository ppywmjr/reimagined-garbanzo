-- AlterEnum
-- The front end's Plan contract uses display-style interval names
-- ('daily' | 'weekly' | 'monthly' | 'yearly'); rename the existing values and
-- add the two new ones.
ALTER TYPE "BillingInterval" ADD VALUE IF NOT EXISTS 'daily';--> statement-breakpoint
ALTER TYPE "BillingInterval" ADD VALUE IF NOT EXISTS 'weekly';--> statement-breakpoint
ALTER TYPE "BillingInterval" RENAME VALUE 'month' TO 'monthly';--> statement-breakpoint
ALTER TYPE "BillingInterval" RENAME VALUE 'year' TO 'yearly';