CREATE TABLE `stripe_webhook_events` (
	`event_id` text PRIMARY KEY NOT NULL,
	`event_type` text NOT NULL,
	`status` text DEFAULT 'completed' NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`processing_started_at` integer,
	`lease_id` text,
	`last_error` text,
	`processed_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `users` ADD `stripe_customer_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_stripe_customer_id_unique` ON `users` (`stripe_customer_id`);
--> statement-breakpoint
ALTER TABLE `stripe_billing_accounts` ADD `team_id` integer;
--> statement-breakpoint
ALTER TABLE `stripe_billing_accounts` ADD `billing_cycle` text;
--> statement-breakpoint
ALTER TABLE `stripe_billing_accounts` ADD `site_quantity` integer;
--> statement-breakpoint
ALTER TABLE `stripe_billing_accounts` ADD `current_period_end` integer;
--> statement-breakpoint
ALTER TABLE `stripe_billing_accounts` ADD `cancel_at_period_end` integer;
