ALTER TABLE `write_jobs` ADD `lead_json` text;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `requests_sent` integer DEFAULT 0 NOT NULL;