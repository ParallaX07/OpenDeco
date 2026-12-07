CREATE TABLE `app_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer,
	`opcode` integer NOT NULL,
	`before_json` text,
	`after_json` text,
	`result` text NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `write_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
CREATE INDEX `audit_log_job_id_idx` ON `audit_log` (`job_id`);--> statement-breakpoint
CREATE TABLE `device_meta` (
	`mac_hash` text PRIMARY KEY NOT NULL,
	`alias` text,
	`notes` text,
	`tags` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`subject` text NOT NULL,
	`detail_json` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `events_at_idx` ON `events` (`at`);--> statement-breakpoint
CREATE INDEX `events_kind_at_idx` ON `events` (`kind`,`at`);--> statement-breakpoint
CREATE TABLE `login_lock` (
	`id` integer PRIMARY KEY NOT NULL,
	`locked` integer DEFAULT false NOT NULL,
	`reason` text,
	`locked_at` integer
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_expires_at_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`opcode` integer NOT NULL,
	`name` text NOT NULL,
	`json` text NOT NULL,
	`read_at` integer NOT NULL,
	`firmware` text
);
--> statement-breakpoint
CREATE INDEX `snapshots_read_at_idx` ON `snapshots` (`read_at`);--> statement-breakpoint
CREATE INDEX `snapshots_opcode_read_at_idx` ON `snapshots` (`opcode`,`read_at`);--> statement-breakpoint
CREATE TABLE `write_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`area` text NOT NULL,
	`opcode` integer NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`request_json` text NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `write_jobs_state_idx` ON `write_jobs` (`state`);--> statement-breakpoint
CREATE INDEX `write_jobs_created_at_idx` ON `write_jobs` (`created_at`);