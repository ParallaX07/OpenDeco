CREATE TABLE `diag_samples` (
	`ts` integer PRIMARY KEY NOT NULL,
	`inet_status` text,
	`dial_status` text,
	`link_status` text,
	`deco_ms` real,
	`deco_loss` real,
	`gateway_ms` real,
	`gateway_loss` real,
	`dns_ms` real,
	`dns_loss` real,
	`v4_ms` real,
	`v4_loss` real,
	`v6_ms` real,
	`v6_loss` real
);
