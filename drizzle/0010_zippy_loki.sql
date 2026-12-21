CREATE TABLE `onu_lock` (
	`id` integer PRIMARY KEY NOT NULL,
	`locked` integer DEFAULT false NOT NULL,
	`reason` text,
	`locked_at` integer,
	`password_hash` text
);
--> statement-breakpoint
CREATE TABLE `speed_tests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`status` text NOT NULL,
	`message` text,
	`latency_ms` real,
	`jitter_ms` real,
	`download_mbps` real,
	`upload_mbps` real,
	`bytes` integer NOT NULL
);
