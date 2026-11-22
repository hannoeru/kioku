CREATE VIRTUAL TABLE `notes_fts` USING fts5(
  title, body, tags,
  content='notes', content_rowid='seq',
  tokenize='porter unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `notes_fts_ai` AFTER INSERT ON `notes` BEGIN
  INSERT INTO notes_fts(rowid, title, body, tags) VALUES (new.seq, new.title, new.body, new.tags);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_ad` AFTER DELETE ON `notes` BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body, tags) VALUES ('delete', old.seq, old.title, old.body, old.tags);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_au` AFTER UPDATE OF title, body, tags_json ON `notes` BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body, tags) VALUES ('delete', old.seq, old.title, old.body, old.tags);
  INSERT INTO notes_fts(rowid, title, body, tags) VALUES (new.seq, new.title, new.body, new.tags);
END;
--> statement-breakpoint
CREATE VIRTUAL TABLE `notes_fts_tri` USING fts5(
  title, body, tags,
  content='notes', content_rowid='seq',
  tokenize='trigram case_sensitive 0 remove_diacritics 1'
);
--> statement-breakpoint
CREATE TRIGGER `notes_fts_tri_ai` AFTER INSERT ON `notes` BEGIN
  INSERT INTO notes_fts_tri(rowid, title, body, tags) VALUES (new.seq, new.title, new.body, new.tags);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_tri_ad` AFTER DELETE ON `notes` BEGIN
  INSERT INTO notes_fts_tri(notes_fts_tri, rowid, title, body, tags) VALUES ('delete', old.seq, old.title, old.body, old.tags);
END;
--> statement-breakpoint
CREATE TRIGGER `notes_fts_tri_au` AFTER UPDATE OF title, body, tags_json ON `notes` BEGIN
  INSERT INTO notes_fts_tri(notes_fts_tri, rowid, title, body, tags) VALUES ('delete', old.seq, old.title, old.body, old.tags);
  INSERT INTO notes_fts_tri(rowid, title, body, tags) VALUES (new.seq, new.title, new.body, new.tags);
END;
