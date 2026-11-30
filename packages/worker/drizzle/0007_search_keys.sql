ALTER TABLE `notes` ADD `title_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `notes` ADD `search_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `notes_search_version` ON `notes` (`search_version`);--> statement-breakpoint
DROP TRIGGER IF EXISTS `notes_fts_ai`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `notes_fts_ad`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `notes_fts_au`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `notes_fts_tri_ai`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `notes_fts_tri_ad`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `notes_fts_tri_au`;--> statement-breakpoint
DROP TABLE IF EXISTS `notes_fts`;--> statement-breakpoint
DROP TABLE IF EXISTS `notes_fts_tri`;--> statement-breakpoint
CREATE VIRTUAL TABLE `notes_fts` USING fts5(
  title, body, tags,
  content='', contentless_delete=1,
  tokenize='porter unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `notes_fts_tri` USING fts5(
  title, body, tags,
  content='', contentless_delete=1,
  tokenize='trigram case_sensitive 0 remove_diacritics 1'
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `notes_fts_bigram` USING fts5(
  title, body, tags,
  content='', contentless_delete=1,
  tokenize='unicode61 remove_diacritics 0'
);
--> statement-breakpoint
CREATE TRIGGER `notes_search_ad` AFTER DELETE ON `notes` BEGIN
  DELETE FROM notes_fts WHERE rowid = old.seq;
  DELETE FROM notes_fts_tri WHERE rowid = old.seq;
  DELETE FROM notes_fts_bigram WHERE rowid = old.seq;
END;
--> statement-breakpoint
CREATE TRIGGER `notes_search_au` AFTER UPDATE OF title, body, tags_json ON `notes` BEGIN
  UPDATE notes SET search_version = 0 WHERE seq = new.seq;
END;
