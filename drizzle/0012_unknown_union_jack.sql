ALTER TABLE `speed_tests` ADD `method` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `speed_tests` ADD `blocked_until` integer;