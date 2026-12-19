CREATE TABLE `recovery_write_block` (
	`id` integer PRIMARY KEY NOT NULL,
	`descriptor` text NOT NULL,
	`blocked_at` integer NOT NULL,
	CONSTRAINT "recovery_write_block_singleton" CHECK("recovery_write_block"."id" IS 1),
	CONSTRAINT "recovery_write_block_time" CHECK(typeof("recovery_write_block"."blocked_at")='integer' AND "recovery_write_block"."blocked_at">=0),
	CONSTRAINT "recovery_write_block_descriptor" CHECK(json_valid("recovery_write_block"."descriptor") AND json_type("recovery_write_block"."descriptor",'$.version') IS 'integer' AND json_extract("recovery_write_block"."descriptor",'$.version') IS 1 AND json_type("recovery_write_block"."descriptor",'$.checkpoint') IS 'object' AND json_type("recovery_write_block"."descriptor",'$.destinationIdentity') IS 'object' AND json_type("recovery_write_block"."descriptor",'$.mode') IS 'text' AND json_extract("recovery_write_block"."descriptor",'$.mode') IN ('complete','shared-only') AND json_type("recovery_write_block"."descriptor",'$.selection.baseline') IS 'object' AND json_type("recovery_write_block"."descriptor",'$.selection.effectSets') IS 'array')
);

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_no_update BEFORE UPDATE ON recovery_write_block BEGIN SELECT RAISE(ABORT,'Recovery write block is immutable'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_no_delete BEFORE DELETE ON recovery_write_block BEGIN SELECT RAISE(ABORT,'Recovery write block is immutable'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_no_replace BEFORE INSERT ON recovery_write_block WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery write block is immutable'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_namespace_insert BEFORE INSERT ON "namespace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_namespace_update BEFORE UPDATE ON "namespace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_namespace_delete BEFORE DELETE ON "namespace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_insert BEFORE INSERT ON "scope" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_update BEFORE UPDATE ON "scope" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_delete BEFORE DELETE ON "scope" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_area_insert BEFORE INSERT ON "scope_area" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_area_update BEFORE UPDATE ON "scope_area" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_area_delete BEFORE DELETE ON "scope_area" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_partition_insert BEFORE INSERT ON "partition" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_partition_update BEFORE UPDATE ON "partition" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_partition_delete BEFORE DELETE ON "partition" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_layer_insert BEFORE INSERT ON "layer" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_layer_update BEFORE UPDATE ON "layer" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_layer_delete BEFORE DELETE ON "layer" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_warp_insert BEFORE INSERT ON "warp" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_warp_update BEFORE UPDATE ON "warp" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_warp_delete BEFORE DELETE ON "warp" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_inventory_insert BEFORE INSERT ON "inventory" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_inventory_update BEFORE UPDATE ON "inventory" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_inventory_delete BEFORE DELETE ON "inventory" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_taskspace_insert BEFORE INSERT ON "taskspace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_taskspace_update BEFORE UPDATE ON "taskspace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_taskspace_delete BEFORE DELETE ON "taskspace" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_card_insert BEFORE INSERT ON "card" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_card_update BEFORE UPDATE ON "card" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_card_delete BEFORE DELETE ON "card" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_insert BEFORE INSERT ON "glue" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_update BEFORE UPDATE ON "glue" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_delete BEFORE DELETE ON "glue" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_rel_insert BEFORE INSERT ON "glue_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_rel_update BEFORE UPDATE ON "glue_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_glue_rel_delete BEFORE DELETE ON "glue_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_rel_insert BEFORE INSERT ON "scope_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_rel_update BEFORE UPDATE ON "scope_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_scope_rel_delete BEFORE DELETE ON "scope_rel" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_insert BEFORE INSERT ON "action" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_update BEFORE UPDATE ON "action" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_delete BEFORE DELETE ON "action" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_set_insert BEFORE INSERT ON "action_effect_set" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_set_update BEFORE UPDATE ON "action_effect_set" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_set_delete BEFORE DELETE ON "action_effect_set" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_execution_insert BEFORE INSERT ON "action_execution" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_execution_update BEFORE UPDATE ON "action_execution" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_execution_delete BEFORE DELETE ON "action_execution" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_insert BEFORE INSERT ON "action_effect" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_update BEFORE UPDATE ON "action_effect" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_effect_delete BEFORE DELETE ON "action_effect" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_context_insert BEFORE INSERT ON "action_context" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_context_update BEFORE UPDATE ON "action_context" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_write_block_action_context_delete BEFORE DELETE ON "action_context" WHEN EXISTS(SELECT 1 FROM recovery_write_block) BEGIN SELECT RAISE(ABORT,'Recovery writes are blocked'); END;
