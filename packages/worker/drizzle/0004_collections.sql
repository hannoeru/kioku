CREATE TABLE `collection_files` (
	`collection` text NOT NULL,
	`path` text NOT NULL,
	`sha256` text NOT NULL,
	`note_id` text NOT NULL,
	PRIMARY KEY(`collection`, `path`)
);
--> statement-breakpoint
CREATE INDEX `collection_files_note` ON `collection_files` (`note_id`);--> statement-breakpoint
CREATE TABLE `collections` (
	`name` text PRIMARY KEY NOT NULL,
	`description` text NOT NULL,
	`updated_at` text NOT NULL
);
