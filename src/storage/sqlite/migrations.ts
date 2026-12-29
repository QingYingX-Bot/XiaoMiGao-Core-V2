// v1 and v2 are frozen historical migration snapshots. v3 renames platform-specific columns and audit events.
import { schema } from './schema.js'
import { hash } from '../../statistics/parser.js'
import { DatabaseSync } from './node-sqlite.js'
export const changes = [
  schema,
  `
CREATE TABLE message_receipts(id INTEGER PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,account_id INTEGER REFERENCES accounts(id),message_id INTEGER REFERENCES messages(id),event_id TEXT,received_at INTEGER NOT NULL,duplicate INTEGER NOT NULL DEFAULT 0,outcome TEXT NOT NULL,created_at INTEGER,updated_at INTEGER);
CREATE INDEX reference_origin ON message_references(message_id);
CREATE INDEX mention_target ON message_mentions(target_platform_id) WHERE target_identity_id IS NULL;
CREATE INDEX receipt_lookup ON message_receipts(message_id);
CREATE INDEX receipt_time ON message_receipts(account_id,received_at);
CREATE INDEX message_identity ON messages(conversation_id,direction,platform_message_id);
ALTER TABLE message_processing ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX process_once ON message_processing(request_id);
ALTER TABLE message_deliveries ADD COLUMN initial_status TEXT;
ALTER TABLE message_deliveries ADD COLUMN payload_json TEXT;
UPDATE message_deliveries SET initial_status=status;
CREATE TABLE parse_staging(generation_id INTEGER REFERENCES stat_generations(id),message_id INTEGER REFERENCES messages(id),checksum TEXT NOT NULL,PRIMARY KEY(generation_id,message_id));
CREATE TABLE parse_history(generation_id INTEGER REFERENCES stat_generations(id),message_id INTEGER REFERENCES messages(id),snapshot TEXT NOT NULL,PRIMARY KEY(generation_id,message_id));
CREATE INDEX event_audit ON events(account_id,event_type);
CREATE INDEX events_audit_id ON events(account_id,json_extract(data_json,'$.audit_id')) WHERE event_type IN ('MESSAGE_AUDIT_PASS','MESSAGE_AUDIT_REJECT');
CREATE INDEX member_lookup ON members(conversation_id,member_openid);
CREATE INDEX users_by_member ON member_daily(generation_id,day,conversation_id);
CREATE INDEX receipt_processing ON message_processing(message_id,processing_stage);
CREATE TABLE legacy_duplicates(account_id INTEGER,day TEXT,n INTEGER,PRIMARY KEY(account_id,day));
INSERT INTO legacy_duplicates SELECT account_id,day,duplicate_count FROM account_daily WHERE generation_id=(SELECT id FROM stat_generations WHERE status='active') AND duplicate_count>0;
PRAGMA user_version=2;`,
  `
ALTER TABLE conversations RENAME COLUMN group_openid TO external_id;
ALTER TABLE conversations RENAME COLUMN union_group_openid TO union_external_id;
ALTER TABLE conversations RENAME COLUMN guild_id TO parent_id;
ALTER TABLE conversations RENAME COLUMN channel_id TO sub_id;
ALTER TABLE user_identities RENAME COLUMN union_openid TO union_external_id;
ALTER TABLE members RENAME COLUMN member_openid TO member_external_id;
DROP INDEX member_lookup;
CREATE INDEX member_lookup ON members(conversation_id,member_external_id);
DROP INDEX events_audit_id;
CREATE INDEX events_audit_id ON events(account_id,json_extract(data_json,'$.auditId')) WHERE event_type IN ('audit.pass','audit.reject');
PRAGMA user_version=3;`,
  `
ALTER TABLE message_processing ADD COLUMN command_text TEXT;
CREATE INDEX processing_command ON message_processing(result, command_text, finished_at);
CREATE INDEX processing_plugin ON message_processing(plugin_name, command_name);
PRAGMA user_version=4;`,
  `
CREATE TABLE render_events(
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  template_key TEXT NOT NULL,
  plugin_key TEXT NOT NULL,
  source TEXT NOT NULL,
  backend TEXT,
  format TEXT NOT NULL,
  ok INTEGER NOT NULL,
  error_code TEXT,
  pages INTEGER NOT NULL DEFAULT 1,
  split INTEGER NOT NULL DEFAULT 0,
  cache_hit INTEGER NOT NULL DEFAULT 0,
  input_bytes INTEGER NOT NULL DEFAULT 0,
  output_bytes INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL,
  queue_ms INTEGER,
  prepare_ms INTEGER,
  backend_ms INTEGER,
  encode_ms INTEGER,
  is_probe INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX render_event_day ON render_events(day, ts);
CREATE INDEX render_event_template ON render_events(template_key, day);
CREATE INDEX render_event_plugin ON render_events(plugin_key, day);
PRAGMA user_version=5;`,
  `
ALTER TABLE render_events ADD COLUMN bot_id TEXT;
CREATE INDEX render_bot_day ON render_events(bot_id, day) WHERE is_probe=0;
CREATE INDEX identity_platform ON user_identities(account_id,platform_id);
CREATE INDEX handled_message ON message_processing(message_id,command_text) WHERE result='handled' AND command_text<>'';
PRAGMA user_version=6;`,
  `
ALTER TABLE messages ADD COLUMN duplicate_of INTEGER REFERENCES messages(id);
CREATE INDEX message_duplicate ON messages(duplicate_of);
PRAGMA user_version=7;`,
]
function fingerprint(sql: any) {
  return JSON.stringify(
    sql
      .prepare(
        "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all(),
  )
}
export function migrate(db: any, readonly: any) {
  const v = db.get('pragma user_version').user_version
  if (v > changes.length || (readonly && !v)) throw Error('Unsupported statistics schema')
  const expected = new DatabaseSync(':memory:')
  try {
    for (const [i, sql] of changes.entries()) {
      const version = i + 1
      if (readonly && version > v) break
      expected.exec(sql)
      if (version <= v) {
        if (db.get('select checksum from schema_migrations where version=?', version)?.checksum !== hash(sql))
          throw Error('Unsupported statistics schema')
      } else {
        db.sql.exec(sql)
        db.add('schema_migrations', { version, name: 'statistics', checksum: hash(sql), applied_at: Date.now() })
        if (!i) db.newGeneration('active')
      }
    }
    if (fingerprint(expected) !== fingerprint(db.sql)) throw Error('Statistics schema drift')
  } finally {
    expected.close()
  }
  db.version = readonly ? v : changes.length
}
