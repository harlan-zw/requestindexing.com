CREATE TABLE `site_host_switches` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`team_id` integer NOT NULL,
	`gscdump_site_id` text NOT NULL,
	`from_host` text NOT NULL,
	`to_host` text NOT NULL,
	`candidate_version` integer NOT NULL,
	`original_identity_json` text NOT NULL,
	`state` text NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_host_switches_active_site_unique` ON `site_host_switches` (`site_id`) WHERE "site_host_switches"."state" IN ('pending_collection', 'promoting');--> statement-breakpoint
CREATE INDEX `site_host_switches_state_idx` ON `site_host_switches` (`state`);