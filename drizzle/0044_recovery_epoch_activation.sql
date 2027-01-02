CREATE TABLE `recovery_epoch_activation` (
	`id` integer PRIMARY KEY NOT NULL,
	`descriptor` text NOT NULL,
	`schema_ver` integer NOT NULL,
	`activated_at` integer NOT NULL,
	CONSTRAINT "recovery_epoch_activation_schema" CHECK(typeof("recovery_epoch_activation"."schema_ver")='integer' AND "recovery_epoch_activation"."schema_ver">=0),
	CONSTRAINT "recovery_epoch_activation_singleton" CHECK("recovery_epoch_activation"."id" IS 1),
	CONSTRAINT "recovery_epoch_activation_time" CHECK(typeof("recovery_epoch_activation"."activated_at")='integer' AND "recovery_epoch_activation"."activated_at">=0),
	CONSTRAINT "recovery_epoch_activation_descriptor" CHECK(json_valid("recovery_epoch_activation"."descriptor") AND json_type("recovery_epoch_activation"."descriptor",'$.version') IS 'integer' AND json_extract("recovery_epoch_activation"."descriptor",'$.version') IS 1 AND json_type("recovery_epoch_activation"."descriptor",'$.checkpoint') IS 'object' AND json_type("recovery_epoch_activation"."descriptor",'$.destinationIdentity') IS 'object' AND json_type("recovery_epoch_activation"."descriptor",'$.mode') IS 'text' AND json_extract("recovery_epoch_activation"."descriptor",'$.mode') IN ('complete','shared-only') AND json_type("recovery_epoch_activation"."descriptor",'$.selection.baseline') IS 'object' AND json_type("recovery_epoch_activation"."descriptor",'$.selection.effectSets') IS 'array')
);

--> statement-breakpoint
CREATE TRIGGER recovery_epoch_activation_no_update BEFORE UPDATE ON recovery_epoch_activation BEGIN SELECT RAISE(ABORT,'Recovery epoch activation is immutable'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_epoch_activation_no_delete BEFORE DELETE ON recovery_epoch_activation BEGIN SELECT RAISE(ABORT,'Recovery epoch activation is immutable'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_epoch_activation_no_replace BEFORE INSERT ON recovery_epoch_activation WHEN EXISTS(SELECT 1 FROM recovery_epoch_activation) BEGIN SELECT RAISE(ABORT,'Recovery epoch activation is immutable'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_epoch_activation_binding BEFORE INSERT ON recovery_epoch_activation WHEN NOT EXISTS(SELECT 1 FROM recovery_write_block b JOIN recovery_materialization_installation m ON m.id=b.id WHERE b.id=1 AND b.descriptor=NEW.descriptor AND m.descriptor=NEW.descriptor) OR EXISTS(SELECT 1 FROM action_capture_scope) BEGIN SELECT RAISE(ABORT,'Recovery activation requires matching blocked bookkeeping and empty scope'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_namespace_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_namespace_insert BEFORE INSERT ON "namespace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_namespace_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_namespace_update BEFORE UPDATE ON "namespace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_namespace_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_namespace_delete BEFORE DELETE ON "namespace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_insert BEFORE INSERT ON "scope" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_update BEFORE UPDATE ON "scope" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_delete BEFORE DELETE ON "scope" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_area_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_area_insert BEFORE INSERT ON "scope_area" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_area_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_area_update BEFORE UPDATE ON "scope_area" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_area_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_area_delete BEFORE DELETE ON "scope_area" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_partition_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_partition_insert BEFORE INSERT ON "partition" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_partition_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_partition_update BEFORE UPDATE ON "partition" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_partition_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_partition_delete BEFORE DELETE ON "partition" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_layer_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_layer_insert BEFORE INSERT ON "layer" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_layer_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_layer_update BEFORE UPDATE ON "layer" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_layer_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_layer_delete BEFORE DELETE ON "layer" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_warp_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_warp_insert BEFORE INSERT ON "warp" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_warp_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_warp_update BEFORE UPDATE ON "warp" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_warp_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_warp_delete BEFORE DELETE ON "warp" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_inventory_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_inventory_insert BEFORE INSERT ON "inventory" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_inventory_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_inventory_update BEFORE UPDATE ON "inventory" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_inventory_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_inventory_delete BEFORE DELETE ON "inventory" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_taskspace_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_taskspace_insert BEFORE INSERT ON "taskspace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_taskspace_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_taskspace_update BEFORE UPDATE ON "taskspace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_taskspace_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_taskspace_delete BEFORE DELETE ON "taskspace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_card_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_card_insert BEFORE INSERT ON "card" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_card_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_card_update BEFORE UPDATE ON "card" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_card_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_card_delete BEFORE DELETE ON "card" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_glue_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_insert BEFORE INSERT ON "glue" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_glue_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_update BEFORE UPDATE ON "glue" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_glue_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_delete BEFORE DELETE ON "glue" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_glue_rel_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_rel_insert BEFORE INSERT ON "glue_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_glue_rel_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_rel_update BEFORE UPDATE ON "glue_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_glue_rel_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_rel_delete BEFORE DELETE ON "glue_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_rel_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_rel_insert BEFORE INSERT ON "scope_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_rel_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_rel_update BEFORE UPDATE ON "scope_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_scope_rel_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_rel_delete BEFORE DELETE ON "scope_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='handler') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_insert BEFORE INSERT ON "action" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_update BEFORE UPDATE ON "action" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_delete BEFORE DELETE ON "action" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_effect_set_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_set_insert BEFORE INSERT ON "action_effect_set" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_effect_set_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_set_update BEFORE UPDATE ON "action_effect_set" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_effect_set_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_set_delete BEFORE DELETE ON "action_effect_set" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_execution_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_execution_insert BEFORE INSERT ON "action_execution" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_execution_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_execution_update BEFORE UPDATE ON "action_execution" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_execution_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_execution_delete BEFORE DELETE ON "action_execution" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_effect_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_insert BEFORE INSERT ON "action_effect" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_effect_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_update BEFORE UPDATE ON "action_effect" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_effect_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_delete BEFORE DELETE ON "action_effect" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_context_insert;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_context_insert BEFORE INSERT ON "action_context" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_context_update;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_context_update BEFORE UPDATE ON "action_context" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
DROP TRIGGER recovery_write_block_action_context_delete;
--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_context_delete BEFORE DELETE ON "action_context" WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor JOIN action_capture_scope c ON c.singleton=a.id WHERE a.id=1 AND c.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=a.schema_ver AND c.phase='publication') BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_capture_scope_insert BEFORE INSERT ON action_capture_scope WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor WHERE a.id=1 AND NEW.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND NEW.schema_ver=a.schema_ver) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_capture_scope_update BEFORE UPDATE ON action_capture_scope WHEN EXISTS(SELECT 1 FROM recovery_write_block) AND NOT EXISTS(SELECT 1 FROM recovery_epoch_activation a JOIN recovery_write_block b ON a.id=b.id AND a.descriptor=b.descriptor JOIN recovery_materialization_installation m ON m.id=a.id AND m.descriptor=a.descriptor WHERE a.id=1 AND NEW.epoch_id=json_extract(a.descriptor,'$.destinationIdentity.epochId') AND NEW.schema_ver=a.schema_ver) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked outside activated capture'); END;
