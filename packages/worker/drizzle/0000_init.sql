CREATE TABLE `audit` (
	`id` integer PRIMARY KEY NOT NULL,
	`at` text NOT NULL,
	`actor_client` text NOT NULL,
	`token_id` text,
	`op` text NOT NULL,
	`note_id` text,
	`summary` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_note` ON `audit` (`note_id`);--> statement-breakpoint
CREATE TABLE `chunks` (
	`note_id` text NOT NULL,
	`idx` integer NOT NULL,
	`text` text NOT NULL,
	`hash` text NOT NULL,
	`vector_id` text,
	`embedded_version` integer,
	PRIMARY KEY(`note_id`, `idx`)
);
--> statement-breakpoint
CREATE TABLE `links` (
	`seq` integer PRIMARY KEY NOT NULL,
	`from_id` text NOT NULL,
	`to_id` text,
	`to_title` text NOT NULL,
	`rel` text NOT NULL,
	`context` text
);
--> statement-breakpoint
CREATE INDEX `links_from` ON `links` (`from_id`);--> statement-breakpoint
CREATE INDEX `links_to` ON `links` (`to_id`);--> statement-breakpoint
CREATE TABLE `note_versions` (
	`note_id` text NOT NULL,
	`version` integer NOT NULL,
	`body` text NOT NULL,
	`frontmatter_json` text NOT NULL,
	`actor` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`note_id`, `version`)
);
--> statement-breakpoint
CREATE TABLE `notes` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`path` text NOT NULL,
	`title` text NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`topic_key` text,
	`body` text NOT NULL,
	`frontmatter_json` text DEFAULT '{}' NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`tags` text GENERATED ALWAYS AS (replace(replace(replace(replace(tags_json, '","', ' '), '["', ''), '"]', ''), '[]', '')) VIRTUAL,
	`version` integer NOT NULL,
	`supersedes` text,
	`superseded_by` text,
	`source_json` text DEFAULT '{}' NOT NULL,
	`content_hash` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notes_id` ON `notes` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `notes_path` ON `notes` (`path`);--> statement-breakpoint
CREATE INDEX `notes_topic_key` ON `notes` (`topic_key`);--> statement-breakpoint
CREATE INDEX `notes_updated` ON `notes` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `notes_created` ON `notes` (`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `observations` (
	`seq` integer PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`category` text NOT NULL,
	`text` text NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `observations_note` ON `observations` (`note_id`);--> statement-breakpoint
CREATE TABLE `tombstones` (
	`content_hash` text PRIMARY KEY NOT NULL,
	`deleted_at` text NOT NULL,
	`reason` text NOT NULL
);
