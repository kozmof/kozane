CREATE TABLE `recovery_materialization_installation` (
	`id` integer PRIMARY KEY NOT NULL,
	`descriptor` text NOT NULL,
	`installed_at` integer NOT NULL,
	CONSTRAINT "recovery_materialization_installation_singleton" CHECK("recovery_materialization_installation"."id" IS 1),
	CONSTRAINT "recovery_materialization_installation_time" CHECK(typeof("recovery_materialization_installation"."installed_at")='integer' AND "recovery_materialization_installation"."installed_at">=0),
	CONSTRAINT "recovery_materialization_installation_descriptor" CHECK(json_valid("recovery_materialization_installation"."descriptor") AND json_type("recovery_materialization_installation"."descriptor",'$.version') IS 'integer' AND json_extract("recovery_materialization_installation"."descriptor",'$.version') IS 1 AND json_type("recovery_materialization_installation"."descriptor",'$.checkpoint') IS 'object' AND json_type("recovery_materialization_installation"."descriptor",'$.destinationIdentity') IS 'object' AND json_type("recovery_materialization_installation"."descriptor",'$.mode') IS 'text' AND json_extract("recovery_materialization_installation"."descriptor",'$.mode') IN ('complete','shared-only') AND json_type("recovery_materialization_installation"."descriptor",'$.selection.baseline') IS 'object' AND json_type("recovery_materialization_installation"."descriptor",'$.selection.effectSets') IS 'array')
);

--> statement-breakpoint
CREATE TRIGGER recovery_materialization_installation_no_update BEFORE UPDATE ON recovery_materialization_installation BEGIN SELECT RAISE(ABORT,'Recovery materialization installation is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER recovery_materialization_installation_no_delete BEFORE DELETE ON recovery_materialization_installation BEGIN SELECT RAISE(ABORT,'Recovery materialization installation is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER recovery_materialization_installation_no_replace BEFORE INSERT ON recovery_materialization_installation WHEN EXISTS(SELECT 1 FROM recovery_materialization_installation) BEGIN SELECT RAISE(ABORT,'Recovery materialization installation is immutable'); END;
