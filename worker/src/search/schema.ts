export const PORTER_TOKENIZER = 'porter unicode61 remove_diacritics 2'
export const TRIGRAM_TOKENIZER = 'trigram case_sensitive 0 remove_diacritics 1'

function ftsTable(name: string, tokenizer: string): string {
  return `
CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING fts5(
  title, body, tags,
  content='notes', content_rowid='seq',
  tokenize='${tokenizer}'
);
CREATE TRIGGER IF NOT EXISTS ${name}_ai AFTER INSERT ON notes BEGIN
  INSERT INTO ${name}(rowid, title, body, tags) VALUES (new.seq, new.title, new.body, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS ${name}_ad AFTER DELETE ON notes BEGIN
  INSERT INTO ${name}(${name}, rowid, title, body, tags) VALUES ('delete', old.seq, old.title, old.body, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS ${name}_au AFTER UPDATE ON notes BEGIN
  INSERT INTO ${name}(${name}, rowid, title, body, tags) VALUES ('delete', old.seq, old.title, old.body, old.tags);
  INSERT INTO ${name}(rowid, title, body, tags) VALUES (new.seq, new.title, new.body, new.tags);
END;`
}

export const SEARCH_DDL = `
CREATE TABLE IF NOT EXISTS notes (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT ''
);
${ftsTable('notes_fts', PORTER_TOKENIZER)}
${ftsTable('notes_fts_tri', TRIGRAM_TOKENIZER)}
`

export function createSearchTables(sql: SqlStorage): void {
  sql.exec(SEARCH_DDL)
}
