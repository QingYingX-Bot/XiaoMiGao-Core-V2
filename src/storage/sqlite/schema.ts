// Frozen v1 schema used by historical migrations. Runtime code uses the v3 generic columns after migration.
// Unmarked columns are TEXT. Integer IDs refer to local rows only.
const tables: Record<string, string> = {
  accounts: 'adapter platform app_id bot_id platform_bot_id nickname avatar_url first_seen_at last_seen_at',
  conversations:
    'account_id scene platform_id group_openid union_group_openid guild_id channel_id peer_identity_id name description category tags_json avatar_url owner_identity_id member_count membership_state receive_scope allow_proactive bot_role first_seen_at last_seen_at last_message_at joined_at left_at profile_updated_at',
  users: 'display_name avatar_url is_bot first_seen_at last_seen_at first_message_at last_message_at',
  user_identities:
    'user_id account_id identity_type platform_id scope_key union_openid nickname avatar_url is_bot verified binding_source first_seen_at last_seen_at',
  members:
    'conversation_id identity_id member_openid nickname card role avatar_url is_bot membership_state visibility first_seen_at last_seen_at joined_at left_at first_message_at last_message_at',
  profile_history:
    'entity_type entity_id source previous_json current_json changed_fields_json effective_at recorded_at',
  messages:
    'account_id conversation_id sender_identity_id member_id direction sender_kind event_type platform_message_id platform_event_id platform_sequence msg_idx msg_seq dedupe_key platform_message_type primary_type content plain_text display_text scene_source scene_ext_json is_mention_bot is_mention_all is_reply is_forward has_attachment has_card has_unknown sender_name_snapshot sender_card_snapshot sender_role_snapshot conversation_name_snapshot event_at received_at stored_at edited_at recalled_at message_state processing_state parser_version',
  message_payloads:
    'message_id payload_json payload_format payload_version sdk_version adapter_version payload_size payload_checksum redacted_fields_json captured_at',
  message_parts:
    'message_id parser_version parent_id part_index part_path part_type platform_type content_role text raw_markup face_id face_type channel_id author_identity_id source_msg_idx data_json',
  message_attachments:
    'message_id part_id attachment_index attachment_type content_type filename file_size width height duration_ms source_url voice_wav_url asr_text metadata_json media_status local_path file_checksum downloaded_at expires_at',
  message_mentions:
    'message_id part_id mention_index mention_type target_identity_id target_platform_id target_name_snapshot target_card_snapshot target_role_snapshot is_bot is_self is_everyone content_role',
  message_references:
    'message_id part_id reference_type target_message_id target_platform_message_id target_msg_idx target_identity_id target_time snapshot_json resolution_state resolved_at',
  message_features:
    'message_id parser_version text_chars visible_chars content_weight text_parts emoji_count face_count animated_face_count image_count gif_count voice_count voice_duration_ms video_count video_duration_ms file_count file_bytes link_count mention_count mention_all_count reply_count forward_count card_count unknown_count is_command is_pure_image is_pure_emoji is_mixed language_json features_json calculated_at',
  message_processing:
    'message_id processing_stage result filter_reason plugin_name rule_name command_name permission is_master started_at finished_at duration_ms error_code',
  message_deliveries:
    'account_id conversation_id message_id trigger_message_id request_id part_index attempt_number send_origin plugin_name platform_message_id audit_id status error_code attempted_at confirmed_at duration_ms',
  events:
    'account_id conversation_id actor_identity_id target_identity_id event_type platform_event_id related_message_id dedupe_key data_json event_at received_at',
  membership_history:
    'conversation_id member_id event_id previous_state current_state previous_role current_role visibility reason operator_identity_id effective_at',
  coverage_intervals:
    'account_id conversation_id connection_state receive_scope source started_at ended_at interruption_reason confidence',
  member_daily:
    'generation_id day conversation_id sender_identity_id sender_kind message_count text_chars content_weight image_count gif_count emoji_count face_count voice_count voice_duration_ms video_count file_count link_count card_count mention_count mentioned_count reply_count replied_count forward_count command_count first_message_at last_message_at',
  conversation_daily:
    'generation_id day conversation_id received_count human_count bot_count sent_count active_users member_count_snapshot text_chars image_count voice_count video_count command_count interaction_count join_count leave_count covered_seconds first_message_at last_message_at',
  account_daily:
    'generation_id day account_id group_received private_received guild_received group_sent private_sent guild_sent reply_sent proactive_sent scheduled_sent failed_attempts unknown_results handled_count ignored_count filtered_count duplicate_count active_groups active_users online_seconds',
  dimension_daily:
    'generation_id day account_id conversation_id subject_key dimension dimension_value metric value',
  stat_policies: 'name version parser_version timezone rules_json description activated_at',
  stat_generations:
    'policy_id parser_version status source_high_watermark processed_count started_at completed_at activated_at error_summary',
  rebuild_jobs:
    'generation_id job_type group_filter account_id conversation_id from_day to_day cursor_message_id total_count processed_count failed_count status started_at finished_at error_summary',
  schema_migrations: 'version name checksum applied_at',
  ingest_checkpoints:
    'account_id source last_event_id last_sequence last_message_id last_received_at last_committed_at pending_count dropped_count',
}
const keys: Record<string, string> = {
  accounts: 'adapter,app_id',
  conversations: 'account_id,scene,platform_id',
  user_identities: 'account_id,identity_type,scope_key,platform_id',
  members: 'conversation_id,identity_id',
  messages: 'dedupe_key',
  message_payloads: 'message_id',
  message_features: 'message_id,parser_version',
  events: 'dedupe_key',
  member_daily: 'generation_id,conversation_id,day,sender_identity_id,sender_kind',
  conversation_daily: 'generation_id,conversation_id,day',
  account_daily: 'generation_id,account_id,day',
  dimension_daily: 'generation_id,account_id,conversation_id,day,subject_key,dimension,dimension_value,metric',
  schema_migrations: 'version',
  ingest_checkpoints: 'account_id,source',
}
const refs: Record<string, string> = {
  account_id: 'accounts',
  conversation_id: 'conversations',
  user_id: 'users',
  member_id: 'members',
  message_id: 'messages',
  target_message_id: 'messages',
  trigger_message_id: 'messages',
  part_id: 'message_parts',
  identity_id: 'user_identities',
  sender_identity_id: 'user_identities',
  generation_id: 'stat_generations',
  policy_id: 'stat_policies',
}
const integer =
  /(_at|_count|_ms|_bytes|_size|_index|_version|_seconds|_attempts|_results|_users|_groups|_sent|_received)$|^(is_|has_|verified$|version$|value$|width$|height$|text_chars$|text_parts$|visible_chars$|content_weight$|allow_proactive$|platform_message_type$|attempt_number$|member_count_snapshot$|source_high_watermark$|cursor_message_id$|parent_id$)/
export const schema =
  Object.entries(tables)
    .map(([name, columns]) => {
      const required = keys[name]?.split(',') || []
      const fields = (columns + ' created_at updated_at').split(' ').map((k) => {
        const type = refs[k] ? 'INTEGER REFERENCES ' + refs[k] + '(id)' : integer.test(k) ? 'INTEGER' : 'TEXT'
        return k + ' ' + type + (required.includes(k) ? ' NOT NULL' : '')
      })
      if (keys[name]) fields.push('UNIQUE(' + keys[name] + ')')
      return 'CREATE TABLE ' + name + ' (id INTEGER PRIMARY KEY,' + fields.join(',') + ');'
    })
    .join('\n') +
  `
CREATE INDEX conversation_time ON messages(conversation_id,event_at);
CREATE INDEX sender_time ON messages(sender_identity_id,event_at);
CREATE INDEX account_time ON messages(account_id,event_at);
CREATE INDEX platform_lookup ON messages(conversation_id,platform_message_id);
CREATE INDEX reference_lookup ON messages(conversation_id,msg_idx);
CREATE INDEX delivery_lookup ON message_deliveries(message_id);
CREATE INDEX audit_lookup ON message_deliveries(account_id,audit_id);
CREATE INDEX parts_lookup ON message_parts(message_id,parser_version);
CREATE INDEX attachment_lookup ON message_attachments(message_id);
CREATE INDEX mention_lookup ON message_mentions(message_id);
CREATE INDEX reference_target ON message_references(target_platform_message_id);
CREATE INDEX ref_idx_lookup ON message_references(target_msg_idx);
CREATE UNIQUE INDEX delivery_request ON message_deliveries(request_id);
CREATE INDEX processing_lookup ON message_processing(message_id);
CREATE INDEX period_lookup ON member_daily(generation_id,day,sender_identity_id);
CREATE UNIQUE INDEX one_active ON stat_generations(status) WHERE status='active';
PRAGMA user_version=1;`
