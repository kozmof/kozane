CREATE TABLE `action_capture_scope` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`root_id` text NOT NULL,
	`action_id` text,
	`effect_set_id` text NOT NULL,
	`device_id` text NOT NULL,
	`epoch_id` text NOT NULL,
	`schema_ver` integer NOT NULL,
	`phase` text NOT NULL,
	CONSTRAINT "action_capture_scope_singleton" CHECK("action_capture_scope"."singleton" IS 1),
	CONSTRAINT "action_capture_scope_identity" CHECK(length(trim("action_capture_scope"."root_id")) BETWEEN 1 AND 1000 AND instr("action_capture_scope"."root_id",char(0))=0 AND length(trim("action_capture_scope"."effect_set_id")) BETWEEN 1 AND 1000 AND instr("action_capture_scope"."effect_set_id",char(0))=0 AND length(trim("action_capture_scope"."device_id")) BETWEEN 1 AND 1000 AND instr("action_capture_scope"."device_id",char(0))=0 AND length(trim("action_capture_scope"."epoch_id")) BETWEEN 1 AND 1000 AND instr("action_capture_scope"."epoch_id",char(0))=0),
	CONSTRAINT "action_capture_scope_schema" CHECK(typeof("action_capture_scope"."schema_ver")='integer' AND "action_capture_scope"."schema_ver">=0),
	CONSTRAINT "action_capture_scope_phase" CHECK(("action_capture_scope"."phase"='handler' AND "action_capture_scope"."action_id" IS NOT NULL AND length(trim("action_capture_scope"."action_id")) BETWEEN 1 AND 1000 AND instr("action_capture_scope"."action_id",char(0))=0) OR ("action_capture_scope"."phase" IN ('between','publication') AND "action_capture_scope"."action_id" IS NULL))
);
