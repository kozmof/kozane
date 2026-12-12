CREATE TABLE `action_context` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`root_id` text,
	`action_id` text,
	`effect_set_id` text,
	`next_ord` integer DEFAULT 0 NOT NULL,
	`next_execution_ord` integer DEFAULT 0 NOT NULL,
	`mode` text DEFAULT 'record' NOT NULL,
	FOREIGN KEY (`root_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`action_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`effect_set_id`) REFERENCES `action_effect_set`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "action_context_singleton" CHECK("action_context"."singleton"=1),
	CONSTRAINT "action_context_mode" CHECK("action_context"."mode" IN ('record','restore','migrate')),
	CONSTRAINT "action_context_counters" CHECK(typeof("action_context"."next_ord")='integer' AND "action_context"."next_ord">=0 AND typeof("action_context"."next_execution_ord")='integer' AND "action_context"."next_execution_ord">=0),
	CONSTRAINT "action_context_markers" CHECK(("action_context"."root_id" IS NULL AND "action_context"."effect_set_id" IS NULL AND "action_context"."action_id" IS NULL AND "action_context"."next_ord"=0 AND "action_context"."next_execution_ord"=0) OR ("action_context"."mode"='record' AND "action_context"."root_id" IS NOT NULL AND "action_context"."effect_set_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `action_effect_set` (
	`id` text PRIMARY KEY NOT NULL,
	`root_id` text NOT NULL,
	`source` text NOT NULL,
	`complete` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`root_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "action_effect_set_identity" CHECK(length(trim("action_effect_set"."id")) BETWEEN 1 AND 1000 AND instr("action_effect_set"."id",char(0))=0),
	CONSTRAINT "action_effect_set_source" CHECK("action_effect_set"."source" IN ('origin','rebase','authoritative')),
	CONSTRAINT "action_effect_set_complete" CHECK("action_effect_set"."complete" IN (0,1))
);
--> statement-breakpoint
CREATE INDEX `action_effect_set_root` ON `action_effect_set` (`root_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `action_effect_set_origin` ON `action_effect_set` (`root_id`) WHERE "action_effect_set"."source"='origin';--> statement-breakpoint
CREATE TABLE `action_effect` (
	`effect_set_id` text NOT NULL,
	`root_id` text NOT NULL,
	`action_id` text NOT NULL,
	`ord` integer NOT NULL,
	`tbl` text NOT NULL,
	`op` text NOT NULL,
	`row_key` text NOT NULL,
	`before_image` text,
	`after_image` text,
	PRIMARY KEY(`effect_set_id`, `ord`),
	FOREIGN KEY (`root_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`effect_set_id`,`action_id`) REFERENCES `action_execution`(`effect_set_id`,`action_id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "action_effect_order" CHECK(typeof("action_effect"."ord")='integer' AND "action_effect"."ord">=0),
	CONSTRAINT "action_effect_table" CHECK("action_effect"."tbl" IN ('namespace','scope','scope_area','partition','layer','warp','inventory','taskspace','card','glue','glue_rel','scope_rel')),
	CONSTRAINT "action_effect_key" CHECK(json_valid("action_effect"."row_key") AND json_type("action_effect"."row_key")='object' AND json("action_effect"."row_key")<>'{}'),
	CONSTRAINT "action_effect_images" CHECK(("action_effect"."op"='I' AND "action_effect"."before_image" IS NULL AND "action_effect"."after_image" IS NOT NULL) OR ("action_effect"."op"='U' AND "action_effect"."before_image" IS NOT NULL AND "action_effect"."after_image" IS NOT NULL) OR ("action_effect"."op"='D' AND "action_effect"."before_image" IS NOT NULL AND "action_effect"."after_image" IS NULL)),
	CONSTRAINT "action_effect_json" CHECK(("action_effect"."before_image" IS NULL OR (json_valid("action_effect"."before_image") AND json_type("action_effect"."before_image")='object')) AND ("action_effect"."after_image" IS NULL OR (json_valid("action_effect"."after_image") AND json_type("action_effect"."after_image")='object')))
);
--> statement-breakpoint
CREATE TABLE `action_execution` (
	`effect_set_id` text NOT NULL,
	`action_id` text NOT NULL,
	`parent_id` text,
	`kind` text NOT NULL,
	`contract_ver` integer NOT NULL,
	`execution_ord` integer NOT NULL,
	`input` text NOT NULL,
	`generated` text NOT NULL,
	PRIMARY KEY(`effect_set_id`, `action_id`),
	FOREIGN KEY (`effect_set_id`) REFERENCES `action_effect_set`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`action_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`effect_set_id`,`parent_id`) REFERENCES `action_execution`(`effect_set_id`,`action_id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "action_execution_order_valid" CHECK(typeof("action_execution"."execution_ord")='integer' AND "action_execution"."execution_ord">=0 AND (("action_execution"."execution_ord"=0 AND "action_execution"."parent_id" IS NULL) OR ("action_execution"."execution_ord">0 AND "action_execution"."parent_id" IS NOT NULL))),
	CONSTRAINT "action_execution_json" CHECK(json_valid("action_execution"."input") AND json_valid("action_execution"."generated") AND json_type("action_execution"."generated")='object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `action_execution_order` ON `action_execution` (`effect_set_id`,`execution_ord`);--> statement-breakpoint
CREATE TABLE `action` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`root_id` text NOT NULL,
	`parent_id` text,
	`kind` text NOT NULL,
	`contract_ver` integer NOT NULL,
	`input` text NOT NULL,
	`generated` text NOT NULL,
	`hlc` text NOT NULL,
	`device_id` text NOT NULL,
	`epoch_id` text NOT NULL,
	`schema_ver` integer NOT NULL,
	FOREIGN KEY (`root_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`parent_id`) REFERENCES `action`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "action_sequence" CHECK("action"."seq">0),
	CONSTRAINT "action_identity" CHECK(length(trim("action"."id")) BETWEEN 1 AND 1000 AND instr("action"."id",char(0))=0 AND length(trim("action"."kind")) BETWEEN 1 AND 1000 AND instr("action"."kind",char(0))=0 AND length(trim("action"."device_id")) BETWEEN 1 AND 1000 AND instr("action"."device_id",char(0))=0 AND length(trim("action"."epoch_id")) BETWEEN 1 AND 1000 AND instr("action"."epoch_id",char(0))=0 AND length(trim("action"."hlc")) BETWEEN 1 AND 1000 AND instr("action"."hlc",char(0))=0),
	CONSTRAINT "action_tree" CHECK(("action"."id"="action"."root_id" AND "action"."parent_id" IS NULL) OR ("action"."id"<>"action"."root_id" AND "action"."parent_id" IS NOT NULL AND "action"."parent_id"<>"action"."id")),
	CONSTRAINT "action_versions" CHECK(typeof("action"."contract_ver")='integer' AND "action"."contract_ver">0 AND typeof("action"."schema_ver")='integer' AND "action"."schema_ver">=0),
	CONSTRAINT "action_json" CHECK(json_valid("action"."input") AND json_valid("action"."generated") AND json_type("action"."generated")='object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `action_id` ON `action` (`id`);--> statement-breakpoint
CREATE INDEX `action_root` ON `action` (`root_id`);
--> statement-breakpoint
INSERT INTO action_context(singleton) VALUES(1);
--> statement-breakpoint
CREATE TRIGGER action_parent_valid BEFORE INSERT ON action WHEN NEW.parent_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM action p WHERE p.id=NEW.parent_id AND p.root_id=NEW.root_id AND p.contract_ver=NEW.contract_ver AND p.schema_ver=NEW.schema_ver AND p.device_id=NEW.device_id AND p.epoch_id=NEW.epoch_id) THEN RAISE(ABORT,'action parent differs from its root') END;
END;
--> statement-breakpoint
CREATE TRIGGER action_original_update BEFORE UPDATE ON action WHEN OLD.seq IS NOT NEW.seq OR OLD.id IS NOT NEW.id OR OLD.root_id IS NOT NEW.root_id OR OLD.parent_id IS NOT NEW.parent_id OR OLD.kind IS NOT NEW.kind OR OLD.contract_ver IS NOT NEW.contract_ver OR OLD.hlc IS NOT NEW.hlc OR OLD.device_id IS NOT NEW.device_id OR OLD.epoch_id IS NOT NEW.epoch_id OR OLD.schema_ver IS NOT NEW.schema_ver OR EXISTS(SELECT 1 FROM action_effect_set s WHERE s.root_id=OLD.root_id AND s.complete=1) BEGIN SELECT RAISE(ABORT,'completed action originals are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_original_delete BEFORE DELETE ON action WHEN EXISTS(SELECT 1 FROM action_effect_set s WHERE s.root_id=OLD.root_id AND s.complete=1) BEGIN SELECT RAISE(ABORT,'completed action originals are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_effect_set_insert BEFORE INSERT ON action_effect_set BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM action_effect_set s WHERE s.id=NEW.id OR (NEW.source='origin' AND s.root_id=NEW.root_id AND s.source='origin')) THEN RAISE(ABORT,'effect sets cannot be replaced or ignored') END;
 SELECT CASE WHEN NEW.complete<>0 OR NOT EXISTS(SELECT 1 FROM action a WHERE a.id=NEW.root_id AND a.root_id=a.id AND a.parent_id IS NULL) THEN RAISE(ABORT,'effect sets require an original root and pending publication') END;
END;
--> statement-breakpoint
CREATE TRIGGER action_effect_set_update BEFORE UPDATE ON action_effect_set WHEN OLD.id IS NOT NEW.id OR OLD.root_id IS NOT NEW.root_id OR OLD.source IS NOT NEW.source OR OLD.complete=1 BEGIN SELECT RAISE(ABORT,'completed effect sets are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_effect_set_delete BEFORE DELETE ON action_effect_set WHEN OLD.complete=1 BEGIN SELECT RAISE(ABORT,'completed effect sets are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_execution_insert BEFORE INSERT ON action_execution BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM action_execution e WHERE e.effect_set_id=NEW.effect_set_id AND (e.action_id=NEW.action_id OR e.execution_ord=NEW.execution_ord)) THEN RAISE(ABORT,'executions cannot be replaced or ignored') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM action_effect_set s JOIN action a ON a.id=NEW.action_id AND a.root_id=s.root_id AND a.kind=NEW.kind AND a.contract_ver=NEW.contract_ver WHERE s.id=NEW.effect_set_id AND s.complete=0 AND ((NEW.execution_ord=0 AND NEW.action_id=s.root_id) OR (NEW.execution_ord>0 AND NEW.action_id<>s.root_id))) THEN RAISE(ABORT,'execution differs from its pending effect set') END;
END;
--> statement-breakpoint
CREATE TRIGGER action_execution_update BEFORE UPDATE ON action_execution WHEN OLD.effect_set_id IS NOT NEW.effect_set_id OR OLD.action_id IS NOT NEW.action_id OR OLD.parent_id IS NOT NEW.parent_id OR OLD.kind IS NOT NEW.kind OR OLD.contract_ver IS NOT NEW.contract_ver OR OLD.execution_ord IS NOT NEW.execution_ord OR EXISTS(SELECT 1 FROM action_effect_set s WHERE s.id=OLD.effect_set_id AND s.complete=1) BEGIN SELECT RAISE(ABORT,'completed executions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_execution_delete BEFORE DELETE ON action_execution WHEN EXISTS(SELECT 1 FROM action_effect_set s WHERE s.id=OLD.effect_set_id AND s.complete=1) BEGIN SELECT RAISE(ABORT,'completed executions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_effect_insert BEFORE INSERT ON action_effect BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM action_effect e WHERE e.effect_set_id=NEW.effect_set_id AND e.ord=NEW.ord) THEN RAISE(ABORT,'effects cannot be replaced or ignored') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM action_effect_set s JOIN action_execution e ON e.effect_set_id=s.id AND e.action_id=NEW.action_id WHERE s.id=NEW.effect_set_id AND s.root_id=NEW.root_id AND s.complete=0) THEN RAISE(ABORT,'effects require an execution in their pending root') END;
END;
--> statement-breakpoint
CREATE TRIGGER action_effect_update BEFORE UPDATE ON action_effect BEGIN SELECT RAISE(ABORT,'captured effects are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_effect_delete BEFORE DELETE ON action_effect BEGIN SELECT RAISE(ABORT,'captured effects are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER action_effect_set_publish BEFORE UPDATE OF complete ON action_effect_set WHEN NEW.complete=1 BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM action_execution e WHERE e.effect_set_id=OLD.id AND e.action_id=OLD.root_id AND e.parent_id IS NULL AND e.execution_ord=0) THEN RAISE(ABORT,'effect set requires its root execution') END;
 SELECT CASE WHEN (SELECT max(execution_ord) FROM action_execution WHERE effect_set_id=OLD.id)<>(SELECT count(*)-1 FROM action_execution WHERE effect_set_id=OLD.id) THEN RAISE(ABORT,'execution order has gaps') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM action_execution e LEFT JOIN action_execution p ON p.effect_set_id=e.effect_set_id AND p.action_id=e.parent_id WHERE e.effect_set_id=OLD.id AND e.parent_id IS NOT NULL AND (p.action_id IS NULL OR p.execution_ord>=e.execution_ord)) THEN RAISE(ABORT,'execution parent must precede its child') END;
 SELECT CASE WHEN (SELECT count(*) FROM action_effect WHERE effect_set_id=OLD.id)>0 AND (SELECT max(ord) FROM action_effect WHERE effect_set_id=OLD.id)<>(SELECT count(*)-1 FROM action_effect WHERE effect_set_id=OLD.id) THEN RAISE(ABORT,'effect order has gaps') END;
END;
--> statement-breakpoint
CREATE TRIGGER action_context_update BEFORE UPDATE ON action_context WHEN NEW.root_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM action_effect_set s WHERE s.id=NEW.effect_set_id AND s.root_id=NEW.root_id AND s.complete=0) OR (NEW.action_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM action_execution e WHERE e.effect_set_id=NEW.effect_set_id AND e.action_id=NEW.action_id)) THEN RAISE(ABORT,'action context differs from its pending execution') END;
END;
--> statement-breakpoint
CREATE TRIGGER action_context_delete BEFORE DELETE ON action_context BEGIN SELECT RAISE(ABORT,'action context singleton is required'); END;
--> statement-breakpoint
CREATE TRIGGER action_original_insert BEFORE INSERT ON action WHEN EXISTS(SELECT 1 FROM action a WHERE a.id=NEW.id OR a.seq=NEW.seq) BEGIN SELECT RAISE(ABORT,'action originals cannot be replaced or ignored'); END;
--> statement-breakpoint
CREATE TRIGGER action_context_insert BEFORE INSERT ON action_context WHEN EXISTS(SELECT 1 FROM action_context) BEGIN SELECT RAISE(ABORT,'action context cannot be replaced or ignored'); END;
