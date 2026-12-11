CREATE TABLE `recovery_materialization` (
	`position` integer PRIMARY KEY NOT NULL,
	`root_id` text NOT NULL,
	`effect_set_id` text NOT NULL,
	FOREIGN KEY (`root_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`effect_set_id`) REFERENCES `action_effect_set`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "recovery_materialization_position" CHECK(typeof("recovery_materialization"."position")='integer' AND "recovery_materialization"."position" BETWEEN 0 AND 9007199254740991)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recovery_materialization_effect_set` ON `recovery_materialization` (`effect_set_id`);
--> statement-breakpoint
CREATE TRIGGER recovery_materialization_append BEFORE INSERT ON recovery_materialization WHEN NEW.position IS NOT (SELECT coalesce(max(position)+1,0) FROM recovery_materialization) OR NOT EXISTS(SELECT 1 FROM recovery_epoch_activation e JOIN recovery_write_block b ON b.id=e.id AND b.descriptor=e.descriptor JOIN recovery_materialization_installation m ON m.id=e.id AND m.descriptor=e.descriptor JOIN action_capture_scope c ON c.singleton=e.id JOIN action_effect_set s ON s.id=NEW.effect_set_id JOIN action a ON a.id=NEW.root_id WHERE e.id=1 AND c.phase='publication' AND c.root_id=NEW.root_id AND c.effect_set_id=NEW.effect_set_id AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver AND s.complete=1 AND s.root_id=NEW.root_id AND a.parent_id IS NULL AND a.root_id=a.id AND a.epoch_id=c.epoch_id AND a.schema_ver=e.schema_ver) BEGIN SELECT RAISE(ABORT,'Materialization append requires dense publication ownership'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_materialization_no_update BEFORE UPDATE ON recovery_materialization BEGIN SELECT RAISE(ABORT,'Recovery materialization is append-only'); END;

--> statement-breakpoint
CREATE TRIGGER recovery_materialization_no_delete BEFORE DELETE ON recovery_materialization BEGIN SELECT RAISE(ABORT,'Recovery materialization is append-only'); END;
