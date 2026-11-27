CREATE TABLE `settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`snapshot_retention_days` integer,
	`github_repository` text,
	`github_branch` text
);
