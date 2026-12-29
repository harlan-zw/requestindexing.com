CREATE TABLE `notification_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`dedupe_key` text NOT NULL,
	`lease_token` text,
	`lease_expires_at` integer,
	`user_id` integer NOT NULL,
	`team_id` integer,
	`type` text NOT NULL,
	`channel` text NOT NULL,
	`category` text NOT NULL,
	`recipient_key` text NOT NULL,
	`reference_type` text,
	`reference_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`sent_at` integer,
	`error` text,
	`last_error_code` text,
	`external_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`metadata` text,
	`last_attempt_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`team_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_deliveries_dedupe_key_unique` ON `notification_deliveries` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `notification_deliveries_burst_idx` ON `notification_deliveries` (`recipient_key`,`channel`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_deliveries_reference_idx` ON `notification_deliveries` (`reference_type`,`reference_id`);--> statement-breakpoint
CREATE TABLE `indexing_alert_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`public_id` text NOT NULL,
	`team_id` integer NOT NULL,
	`user_id` integer,
	`site_id` text,
	`name` text NOT NULL,
	`preset_id` text NOT NULL,
	`kind` text NOT NULL,
	`params` text NOT NULL,
	`channels` text NOT NULL,
	`disabled` integer DEFAULT 0 NOT NULL,
	`next_send_at` integer,
	`delivery_lease_token` text,
	`delivery_lease_expires_at` integer,
	`last_evaluated_at` integer,
	`last_sent_at` integer,
	`last_failed_at` integer,
	`last_failure_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`team_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `indexing_alert_rules_public_id_unique` ON `indexing_alert_rules` (`public_id`);--> statement-breakpoint
CREATE INDEX `indexing_alert_rules_team_idx` ON `indexing_alert_rules` (`team_id`);--> statement-breakpoint
CREATE INDEX `indexing_alert_rules_site_idx` ON `indexing_alert_rules` (`site_id`);--> statement-breakpoint
CREATE INDEX `indexing_alert_rules_due_idx` ON `indexing_alert_rules` (`next_send_at`) WHERE `disabled` = 0 AND `next_send_at` IS NOT NULL;--> statement-breakpoint
CREATE TABLE `alert_incidents` (
	`alert_id` text NOT NULL,
	`event_key` text NOT NULL,
	`episode_id` text NOT NULL,
	`site_id` text,
	`state` text DEFAULT 'claimed' NOT NULL,
	`claim_token` text,
	`claim_expires_at` integer,
	`delivery_token` text,
	`delivery_intent` text,
	`opened_at` integer NOT NULL,
	`last_observed_at` integer NOT NULL,
	`resolved_at` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`alert_id`, `event_key`),
	FOREIGN KEY (`alert_id`) REFERENCES `indexing_alert_rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_alert_incidents_site_state` ON `alert_incidents` (`site_id`,`state`);--> statement-breakpoint
CREATE TABLE `alert_delivery_outbox` (
	`alert_id` text NOT NULL,
	`episode_id` text NOT NULL,
	`event_key` text NOT NULL,
	`email_event_key` text NOT NULL,
	`incident_claim_token` text NOT NULL,
	`team_id` integer NOT NULL,
	`site_id` text,
	`payload` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`dispatch_token` text,
	`dispatch_expires_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`realtime_dispatched_at` integer,
	`email_sent_at` integer,
	`queued_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`alert_id`, `episode_id`),
	FOREIGN KEY (`alert_id`) REFERENCES `indexing_alert_rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`team_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_alert_delivery_outbox_state_expiry` ON `alert_delivery_outbox` (`state`,`dispatch_expires_at`);--> statement-breakpoint
CREATE INDEX `idx_alert_delivery_outbox_team_queued` ON `alert_delivery_outbox` (`team_id`,`queued_at`);--> statement-breakpoint
CREATE INDEX `idx_alert_delivery_outbox_team_email_sent` ON `alert_delivery_outbox` (`team_id`,`email_sent_at`);--> statement-breakpoint
CREATE TABLE `indexing_digests` (
	`id` text PRIMARY KEY NOT NULL,
	`public_id` text NOT NULL,
	`team_id` integer NOT NULL,
	`user_id` integer,
	`site_id` text,
	`rule_id` text,
	`period` text NOT NULL,
	`period_label` text NOT NULL,
	`share_token` text NOT NULL,
	`generated_at` integer NOT NULL,
	`sent_at` integer,
	`delivery_status` text DEFAULT 'pending' NOT NULL,
	`delivery_error` text,
	`payload` text NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`team_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`rule_id`) REFERENCES `indexing_alert_rules`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `indexing_digests_public_id_unique` ON `indexing_digests` (`public_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `indexing_digests_share_token_unique` ON `indexing_digests` (`share_token`);--> statement-breakpoint
CREATE INDEX `indexing_digests_team_period_idx` ON `indexing_digests` (`team_id`,`period`);--> statement-breakpoint
CREATE UNIQUE INDEX `indexing_digests_rule_period_unique` ON `indexing_digests` (`rule_id`,`period`) WHERE `rule_id` IS NOT NULL;
