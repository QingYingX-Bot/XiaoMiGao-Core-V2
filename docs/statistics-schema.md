# 专用 SQLite 字典

版本 7，共 32 张表。由 dev/scripts/statistics/schema.mjs 从实际迁移链生成。平台 ID 用文本，业务时间戳用毫秒，day 按激活时区分日。

消息主表和脱敏快照用于回放。接收尝试和发送尝试分别保存重复投递及请求结果。派生明细与汇总随规则重算。legacy_duplicates 只保存本项目第一版库已知的每日历史重复数，原始接收时间无法恢复。

资料、身份绑定、媒体元数据由平台按权限提供。空值表示未取得或未计算。mentioned_count、replied_count、member_count_snapshot、interaction_count、join_count、leave_count、covered_seconds、online_seconds、language_json、pending_count、dropped_count 为预留字段。覆盖提示和当前队列状态分别来自区间记录及运行服务。

## accounts · 账号

唯一键 adapter + app_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|adapter|TEXT|必填|
|platform|TEXT|可空|
|app_id|TEXT|必填|
|bot_id|TEXT|可空|
|platform_bot_id|TEXT|可空|
|nickname|TEXT|可空|
|avatar_url|TEXT|可空|
|first_seen_at|INTEGER|可空|
|last_seen_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## conversations · 会话

唯一键 account_id + scene + platform_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|account_id|INTEGER|必填 → accounts.id|
|scene|TEXT|必填|
|platform_id|TEXT|必填|
|external_id|TEXT|可空|
|union_external_id|TEXT|可空|
|parent_id|TEXT|可空|
|sub_id|TEXT|可空|
|peer_identity_id|TEXT|可空|
|name|TEXT|可空|
|description|TEXT|可空|
|category|TEXT|可空|
|tags_json|TEXT|可空|
|avatar_url|TEXT|可空|
|owner_identity_id|TEXT|可空|
|member_count|INTEGER|可空|
|membership_state|TEXT|可空|
|receive_scope|TEXT|可空|
|allow_proactive|INTEGER|可空|
|bot_role|TEXT|可空|
|first_seen_at|INTEGER|可空|
|last_seen_at|INTEGER|可空|
|last_message_at|INTEGER|可空|
|joined_at|INTEGER|可空|
|left_at|INTEGER|可空|
|profile_updated_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## users · 用户

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|display_name|TEXT|可空|
|avatar_url|TEXT|可空|
|is_bot|INTEGER|可空|
|first_seen_at|INTEGER|可空|
|last_seen_at|INTEGER|可空|
|first_message_at|INTEGER|可空|
|last_message_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## user_identities · 分域身份

唯一键 account_id + identity_type + scope_key + platform_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|user_id|INTEGER|可空 → users.id|
|account_id|INTEGER|必填 → accounts.id|
|identity_type|TEXT|必填|
|platform_id|TEXT|必填|
|scope_key|TEXT|必填|
|union_external_id|TEXT|可空|
|nickname|TEXT|可空|
|avatar_url|TEXT|可空|
|is_bot|INTEGER|可空|
|verified|INTEGER|可空|
|binding_source|TEXT|可空|
|first_seen_at|INTEGER|可空|
|last_seen_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## members · 群成员

唯一键 conversation_id + identity_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|conversation_id|INTEGER|必填 → conversations.id|
|identity_id|INTEGER|必填 → user_identities.id|
|member_external_id|TEXT|可空|
|nickname|TEXT|可空|
|card|TEXT|可空|
|role|TEXT|可空|
|avatar_url|TEXT|可空|
|is_bot|INTEGER|可空|
|membership_state|TEXT|可空|
|visibility|TEXT|可空|
|first_seen_at|INTEGER|可空|
|last_seen_at|INTEGER|可空|
|joined_at|INTEGER|可空|
|left_at|INTEGER|可空|
|first_message_at|INTEGER|可空|
|last_message_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## profile_history · 资料变更

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|entity_type|TEXT|可空|
|entity_id|TEXT|可空|
|source|TEXT|可空|
|previous_json|TEXT|可空|
|current_json|TEXT|可空|
|changed_fields_json|TEXT|可空|
|effective_at|INTEGER|可空|
|recorded_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## messages · 消息

唯一键 dedupe_key

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|account_id|INTEGER|可空 → accounts.id|
|conversation_id|INTEGER|可空 → conversations.id|
|sender_identity_id|INTEGER|可空 → user_identities.id|
|member_id|INTEGER|可空 → members.id|
|direction|TEXT|可空|
|sender_kind|TEXT|可空|
|event_type|TEXT|可空|
|platform_message_id|TEXT|可空|
|platform_event_id|TEXT|可空|
|platform_sequence|TEXT|可空|
|msg_idx|TEXT|可空|
|msg_seq|TEXT|可空|
|dedupe_key|TEXT|必填|
|platform_message_type|INTEGER|可空|
|primary_type|TEXT|可空|
|content|TEXT|可空|
|plain_text|TEXT|可空|
|display_text|TEXT|可空|
|scene_source|TEXT|可空|
|scene_ext_json|TEXT|可空|
|is_mention_bot|INTEGER|可空|
|is_mention_all|INTEGER|可空|
|is_reply|INTEGER|可空|
|is_forward|INTEGER|可空|
|has_attachment|INTEGER|可空|
|has_card|INTEGER|可空|
|has_unknown|INTEGER|可空|
|sender_name_snapshot|TEXT|可空|
|sender_card_snapshot|TEXT|可空|
|sender_role_snapshot|TEXT|可空|
|conversation_name_snapshot|TEXT|可空|
|event_at|INTEGER|可空|
|received_at|INTEGER|可空|
|stored_at|INTEGER|可空|
|edited_at|INTEGER|可空|
|recalled_at|INTEGER|可空|
|message_state|TEXT|可空|
|processing_state|TEXT|可空|
|parser_version|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|
|duplicate_of|INTEGER|可空 → messages.id|

## message_payloads · 脱敏快照

唯一键 message_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|必填 → messages.id|
|payload_json|TEXT|可空|
|payload_format|TEXT|可空|
|payload_version|INTEGER|可空|
|sdk_version|INTEGER|可空|
|adapter_version|INTEGER|可空|
|payload_size|INTEGER|可空|
|payload_checksum|TEXT|可空|
|redacted_fields_json|TEXT|可空|
|captured_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_parts · 分段

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|可空 → messages.id|
|parser_version|INTEGER|可空|
|parent_id|INTEGER|可空|
|part_index|INTEGER|可空|
|part_path|TEXT|可空|
|part_type|TEXT|可空|
|platform_type|TEXT|可空|
|content_role|TEXT|可空|
|text|TEXT|可空|
|raw_markup|TEXT|可空|
|face_id|TEXT|可空|
|face_type|TEXT|可空|
|channel_id|TEXT|可空|
|author_identity_id|TEXT|可空|
|source_msg_idx|TEXT|可空|
|data_json|TEXT|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_attachments · 附件

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|可空 → messages.id|
|part_id|INTEGER|可空 → message_parts.id|
|attachment_index|INTEGER|可空|
|attachment_type|TEXT|可空|
|content_type|TEXT|可空|
|filename|TEXT|可空|
|file_size|INTEGER|可空|
|width|INTEGER|可空|
|height|INTEGER|可空|
|duration_ms|INTEGER|可空|
|source_url|TEXT|可空|
|voice_wav_url|TEXT|可空|
|asr_text|TEXT|可空|
|metadata_json|TEXT|可空|
|media_status|TEXT|可空|
|local_path|TEXT|可空|
|file_checksum|TEXT|可空|
|downloaded_at|INTEGER|可空|
|expires_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_mentions · 提及

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|可空 → messages.id|
|part_id|INTEGER|可空 → message_parts.id|
|mention_index|INTEGER|可空|
|mention_type|TEXT|可空|
|target_identity_id|TEXT|可空|
|target_platform_id|TEXT|可空|
|target_name_snapshot|TEXT|可空|
|target_card_snapshot|TEXT|可空|
|target_role_snapshot|TEXT|可空|
|is_bot|INTEGER|可空|
|is_self|INTEGER|可空|
|is_everyone|INTEGER|可空|
|content_role|TEXT|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_references · 引用

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|可空 → messages.id|
|part_id|INTEGER|可空 → message_parts.id|
|reference_type|TEXT|可空|
|target_message_id|INTEGER|可空 → messages.id|
|target_platform_message_id|TEXT|可空|
|target_msg_idx|TEXT|可空|
|target_identity_id|TEXT|可空|
|target_time|TEXT|可空|
|snapshot_json|TEXT|可空|
|resolution_state|TEXT|可空|
|resolved_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_features · 特征

唯一键 message_id + parser_version

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|必填 → messages.id|
|parser_version|INTEGER|必填|
|text_chars|INTEGER|可空|
|visible_chars|INTEGER|可空|
|content_weight|INTEGER|可空|
|text_parts|INTEGER|可空|
|emoji_count|INTEGER|可空|
|face_count|INTEGER|可空|
|animated_face_count|INTEGER|可空|
|image_count|INTEGER|可空|
|gif_count|INTEGER|可空|
|voice_count|INTEGER|可空|
|voice_duration_ms|INTEGER|可空|
|video_count|INTEGER|可空|
|video_duration_ms|INTEGER|可空|
|file_count|INTEGER|可空|
|file_bytes|INTEGER|可空|
|link_count|INTEGER|可空|
|mention_count|INTEGER|可空|
|mention_all_count|INTEGER|可空|
|reply_count|INTEGER|可空|
|forward_count|INTEGER|可空|
|card_count|INTEGER|可空|
|unknown_count|INTEGER|可空|
|is_command|INTEGER|可空|
|is_pure_image|INTEGER|可空|
|is_pure_emoji|INTEGER|可空|
|is_mixed|INTEGER|可空|
|language_json|TEXT|可空|
|features_json|TEXT|可空|
|calculated_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_processing · 分发记录

唯一键 request_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|message_id|INTEGER|可空 → messages.id|
|processing_stage|TEXT|可空|
|result|TEXT|可空|
|filter_reason|TEXT|可空|
|plugin_name|TEXT|可空|
|rule_name|TEXT|可空|
|command_name|TEXT|可空|
|permission|TEXT|可空|
|is_master|INTEGER|可空|
|started_at|INTEGER|可空|
|finished_at|INTEGER|可空|
|duration_ms|INTEGER|可空|
|error_code|TEXT|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|
|request_id|TEXT|可空|
|command_text|TEXT|可空|

## message_deliveries · 发送尝试

唯一键 request_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|account_id|INTEGER|可空 → accounts.id|
|conversation_id|INTEGER|可空 → conversations.id|
|message_id|INTEGER|可空 → messages.id|
|trigger_message_id|INTEGER|可空 → messages.id|
|request_id|TEXT|可空|
|part_index|INTEGER|可空|
|attempt_number|INTEGER|可空|
|send_origin|TEXT|可空|
|plugin_name|TEXT|可空|
|platform_message_id|TEXT|可空|
|audit_id|TEXT|可空|
|status|TEXT|可空|
|error_code|TEXT|可空|
|attempted_at|INTEGER|可空|
|confirmed_at|INTEGER|可空|
|duration_ms|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|
|initial_status|TEXT|可空|
|payload_json|TEXT|可空|

## events · 通知

唯一键 dedupe_key

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|account_id|INTEGER|可空 → accounts.id|
|conversation_id|INTEGER|可空 → conversations.id|
|actor_identity_id|TEXT|可空|
|target_identity_id|TEXT|可空|
|event_type|TEXT|可空|
|platform_event_id|TEXT|可空|
|related_message_id|TEXT|可空|
|dedupe_key|TEXT|必填|
|data_json|TEXT|可空|
|event_at|INTEGER|可空|
|received_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## membership_history · 成员历史

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|conversation_id|INTEGER|可空 → conversations.id|
|member_id|INTEGER|可空 → members.id|
|event_id|TEXT|可空|
|previous_state|TEXT|可空|
|current_state|TEXT|可空|
|previous_role|TEXT|可空|
|current_role|TEXT|可空|
|visibility|TEXT|可空|
|reason|TEXT|可空|
|operator_identity_id|TEXT|可空|
|effective_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## coverage_intervals · 覆盖区间

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|account_id|INTEGER|可空 → accounts.id|
|conversation_id|INTEGER|可空 → conversations.id|
|connection_state|TEXT|可空|
|receive_scope|TEXT|可空|
|source|TEXT|可空|
|started_at|INTEGER|可空|
|ended_at|INTEGER|可空|
|interruption_reason|TEXT|可空|
|confidence|TEXT|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## member_daily · 成员日报

唯一键 generation_id + conversation_id + day + sender_identity_id + sender_kind

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|generation_id|INTEGER|必填 → stat_generations.id|
|day|TEXT|必填|
|conversation_id|INTEGER|必填 → conversations.id|
|sender_identity_id|INTEGER|必填 → user_identities.id|
|sender_kind|TEXT|必填|
|message_count|INTEGER|可空|
|text_chars|INTEGER|可空|
|content_weight|INTEGER|可空|
|image_count|INTEGER|可空|
|gif_count|INTEGER|可空|
|emoji_count|INTEGER|可空|
|face_count|INTEGER|可空|
|voice_count|INTEGER|可空|
|voice_duration_ms|INTEGER|可空|
|video_count|INTEGER|可空|
|file_count|INTEGER|可空|
|link_count|INTEGER|可空|
|card_count|INTEGER|可空|
|mention_count|INTEGER|可空|
|mentioned_count|INTEGER|可空|
|reply_count|INTEGER|可空|
|replied_count|INTEGER|可空|
|forward_count|INTEGER|可空|
|command_count|INTEGER|可空|
|first_message_at|INTEGER|可空|
|last_message_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## conversation_daily · 会话日报

唯一键 generation_id + conversation_id + day

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|generation_id|INTEGER|必填 → stat_generations.id|
|day|TEXT|必填|
|conversation_id|INTEGER|必填 → conversations.id|
|received_count|INTEGER|可空|
|human_count|INTEGER|可空|
|bot_count|INTEGER|可空|
|sent_count|INTEGER|可空|
|active_users|INTEGER|可空|
|member_count_snapshot|INTEGER|可空|
|text_chars|INTEGER|可空|
|image_count|INTEGER|可空|
|voice_count|INTEGER|可空|
|video_count|INTEGER|可空|
|command_count|INTEGER|可空|
|interaction_count|INTEGER|可空|
|join_count|INTEGER|可空|
|leave_count|INTEGER|可空|
|covered_seconds|INTEGER|可空|
|first_message_at|INTEGER|可空|
|last_message_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## account_daily · 账号日报

唯一键 generation_id + account_id + day

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|generation_id|INTEGER|必填 → stat_generations.id|
|day|TEXT|必填|
|account_id|INTEGER|必填 → accounts.id|
|group_received|INTEGER|可空|
|private_received|INTEGER|可空|
|guild_received|INTEGER|可空|
|group_sent|INTEGER|可空|
|private_sent|INTEGER|可空|
|guild_sent|INTEGER|可空|
|reply_sent|INTEGER|可空|
|proactive_sent|INTEGER|可空|
|scheduled_sent|INTEGER|可空|
|failed_attempts|INTEGER|可空|
|unknown_results|INTEGER|可空|
|handled_count|INTEGER|可空|
|ignored_count|INTEGER|可空|
|filtered_count|INTEGER|可空|
|duplicate_count|INTEGER|可空|
|active_groups|INTEGER|可空|
|active_users|INTEGER|可空|
|online_seconds|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## dimension_daily · 维度日报

唯一键 generation_id + account_id + conversation_id + day + subject_key + dimension + dimension_value + metric

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|generation_id|INTEGER|必填 → stat_generations.id|
|day|TEXT|必填|
|account_id|INTEGER|必填 → accounts.id|
|conversation_id|INTEGER|必填 → conversations.id|
|subject_key|TEXT|必填|
|dimension|TEXT|必填|
|dimension_value|TEXT|必填|
|metric|TEXT|必填|
|value|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## stat_policies · 规则版本

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|name|TEXT|可空|
|version|INTEGER|可空|
|parser_version|INTEGER|可空|
|timezone|TEXT|可空|
|rules_json|TEXT|可空|
|description|TEXT|可空|
|activated_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## stat_generations · 汇总版本

唯一键 status（仅 active 行）

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|policy_id|INTEGER|可空 → stat_policies.id|
|parser_version|INTEGER|可空|
|status|TEXT|可空|
|source_high_watermark|INTEGER|可空|
|processed_count|INTEGER|可空|
|started_at|INTEGER|可空|
|completed_at|INTEGER|可空|
|activated_at|INTEGER|可空|
|error_summary|TEXT|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## rebuild_jobs · 重算任务

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|generation_id|INTEGER|可空 → stat_generations.id|
|job_type|TEXT|可空|
|group_filter|TEXT|可空|
|account_id|INTEGER|可空 → accounts.id|
|conversation_id|INTEGER|可空 → conversations.id|
|from_day|TEXT|可空|
|to_day|TEXT|可空|
|cursor_message_id|INTEGER|可空|
|total_count|INTEGER|可空|
|processed_count|INTEGER|可空|
|failed_count|INTEGER|可空|
|status|TEXT|可空|
|started_at|INTEGER|可空|
|finished_at|INTEGER|可空|
|error_summary|TEXT|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## schema_migrations · 结构变更

唯一键 version

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|version|INTEGER|必填|
|name|TEXT|可空|
|checksum|TEXT|可空|
|applied_at|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## ingest_checkpoints · 采集进度

唯一键 account_id + source

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|account_id|INTEGER|必填 → accounts.id|
|source|TEXT|必填|
|last_event_id|TEXT|可空|
|last_sequence|TEXT|可空|
|last_message_id|TEXT|可空|
|last_received_at|INTEGER|可空|
|last_committed_at|INTEGER|可空|
|pending_count|INTEGER|可空|
|dropped_count|INTEGER|可空|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## message_receipts · 接收尝试

唯一键 request_id

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|request_id|TEXT|必填|
|account_id|INTEGER|可空 → accounts.id|
|message_id|INTEGER|可空 → messages.id|
|event_id|TEXT|可空|
|received_at|INTEGER|必填|
|duplicate|INTEGER|必填|
|outcome|TEXT|必填|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|

## parse_staging · 解析切换暂存

唯一键 generation_id + message_id

|字段|类型|约束|
|---|---|---|
|generation_id|INTEGER|主键 → stat_generations.id|
|message_id|INTEGER|主键 → messages.id|
|checksum|TEXT|必填|

## parse_history · 旧版派生明细

唯一键 generation_id + message_id

|字段|类型|约束|
|---|---|---|
|generation_id|INTEGER|主键 → stat_generations.id|
|message_id|INTEGER|主键 → messages.id|
|snapshot|TEXT|必填|

## legacy_duplicates · 旧版每日重复投递基数

唯一键 account_id + day

|字段|类型|约束|
|---|---|---|
|account_id|INTEGER|主键|
|day|TEXT|主键|
|n|INTEGER|可空|

## render_events · 渲染事件

|字段|类型|约束|
|---|---|---|
|id|INTEGER|主键|
|ts|INTEGER|必填|
|day|TEXT|必填|
|hour|INTEGER|必填|
|template_key|TEXT|必填|
|plugin_key|TEXT|必填|
|source|TEXT|必填|
|backend|TEXT|可空|
|format|TEXT|必填|
|ok|INTEGER|必填|
|error_code|TEXT|可空|
|pages|INTEGER|必填|
|split|INTEGER|必填|
|cache_hit|INTEGER|必填|
|input_bytes|INTEGER|必填|
|output_bytes|INTEGER|必填|
|duration_ms|INTEGER|必填|
|queue_ms|INTEGER|可空|
|prepare_ms|INTEGER|可空|
|backend_ms|INTEGER|可空|
|encode_ms|INTEGER|可空|
|is_probe|INTEGER|必填|
|created_at|INTEGER|可空|
|updated_at|INTEGER|可空|
|bot_id|TEXT|可空|
