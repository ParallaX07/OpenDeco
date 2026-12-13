ALTER TABLE `write_jobs` ADD `rollback_state` text;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `rollback_deadline` integer;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `rollback_reason` text;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `rollback_check_json` text;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `rollback_job_id` integer;--> statement-breakpoint
ALTER TABLE `write_jobs` ADD `rollback_of` integer;