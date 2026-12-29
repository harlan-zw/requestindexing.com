CREATE INDEX `users_gsc_auth_due_idx` ON `users` (`gsc_auth_failing_since`)
WHERE `gscdump_user_id` IS NOT NULL AND `gsc_auth_failing_since` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `users_gsc_auth_cursor_idx` ON `users` (`user_id`, `gscdump_user_id`)
WHERE `gscdump_user_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `drip_emails_user_created_idx` ON `drip_emails` (`user_id`, `created_at` DESC);
