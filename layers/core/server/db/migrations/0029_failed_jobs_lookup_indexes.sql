CREATE INDEX `failed_jobs_failed_at_idx` ON `failed_jobs` (`failed_at`);--> statement-breakpoint
CREATE INDEX `failed_jobs_user_failed_at_idx` ON `failed_jobs` (`user_id`,`failed_at`);--> statement-breakpoint
CREATE INDEX `failed_jobs_site_failed_at_idx` ON `failed_jobs` (`site_id`,`failed_at`);