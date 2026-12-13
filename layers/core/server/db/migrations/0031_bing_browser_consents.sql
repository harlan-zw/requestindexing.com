CREATE TABLE `bing_browser_consents` (
	`session_key` text PRIMARY KEY NOT NULL,
	`attempt` text NOT NULL,
	`site_id` text NOT NULL,
	`verifier` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bing_browser_consents_expires_at_idx` ON `bing_browser_consents` (`expires_at`);