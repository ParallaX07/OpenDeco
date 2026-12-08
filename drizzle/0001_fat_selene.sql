ALTER TABLE `write_jobs` ADD `name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `disruptive` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `read_name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `paths_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `expected_json` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `restore_json` text;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `snapshot_id` integer;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `snapshot_ids_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `mode` text DEFAULT 'fake' NOT NULL;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `host_key` text;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `busy_until` integer;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `restore_attempted` integer DEFAULT false NOT NULL;