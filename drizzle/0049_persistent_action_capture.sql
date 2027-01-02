-- Persistent recording buffers are owned by one SQLite writer and cleared after publication.
CREATE TABLE "kozane_action_capture_context" (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), root_id TEXT NOT NULL, effect_set_id TEXT NOT NULL,
 action_id TEXT, execution_ord INTEGER, next_ord INTEGER NOT NULL DEFAULT 0, next_execution_ord INTEGER NOT NULL DEFAULT 0,
 CHECK(typeof(next_ord)='integer' AND next_ord BETWEEN 0 AND 9007199254740991),
 CHECK(typeof(next_execution_ord)='integer' AND next_execution_ord BETWEEN 0 AND 9007199254740991),
 CHECK((action_id IS NULL AND execution_ord IS NULL) OR (action_id IS NOT NULL AND typeof(execution_ord)='integer' AND execution_ord>=0 AND execution_ord<next_execution_ord))
);
--> statement-breakpoint
CREATE TABLE "kozane_action_capture_effect" (
 ord INTEGER PRIMARY KEY CHECK(ord>=0), action_id TEXT NOT NULL, execution_ord INTEGER NOT NULL,
 tbl TEXT NOT NULL, op TEXT NOT NULL, row_key TEXT NOT NULL, before_image TEXT, after_image TEXT
);
--> statement-breakpoint
CREATE TRIGGER kozane_action_capture_context_insert BEFORE INSERT ON "kozane_action_capture_context" BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM "kozane_action_capture_effect") OR NOT EXISTS(SELECT 1 FROM action_capture_scope WHERE singleton=NEW.singleton AND root_id=NEW.root_id AND effect_set_id=NEW.effect_set_id AND phase='between' AND action_id IS NULL) THEN RAISE(ABORT,'Persistent capture requires an empty owning buffer') END;
END;
--> statement-breakpoint
CREATE TRIGGER kozane_action_capture_context_update BEFORE UPDATE ON "kozane_action_capture_context" BEGIN
 SELECT CASE WHEN OLD.singleton IS NOT NEW.singleton OR OLD.root_id IS NOT NEW.root_id OR OLD.effect_set_id IS NOT NEW.effect_set_id THEN RAISE(ABORT,'Capture buffer identity is immutable') END;
END;
--> statement-breakpoint
CREATE TRIGGER kozane_action_capture_context_delete BEFORE DELETE ON "kozane_action_capture_context" BEGIN
 SELECT CASE WHEN NOT (EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id JOIN action_effect_set e ON e.id=c.effect_set_id AND e.root_id=c.root_id AND e.complete=1 WHERE c.singleton=1 AND c.action_id IS NULL AND s.action_id IS NULL AND s.phase='publication')) OR EXISTS(SELECT 1 FROM "kozane_action_capture_effect") THEN RAISE(ABORT,'Capture buffer cleanup requires completed publication') END;
END;
--> statement-breakpoint
CREATE TRIGGER kozane_action_capture_effect_insert BEFORE INSERT ON "kozane_action_capture_effect" BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.phase='handler' AND s.action_id=c.action_id WHERE c.singleton=1 AND c.action_id=NEW.action_id AND c.execution_ord=NEW.execution_ord AND c.next_ord=NEW.ord) THEN RAISE(ABORT,'Captured effect attribution differs from its handler') END;
END;
--> statement-breakpoint
CREATE TRIGGER kozane_action_capture_effect_update BEFORE UPDATE ON "kozane_action_capture_effect" BEGIN SELECT RAISE(ABORT,'Captured effects are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER kozane_action_capture_effect_delete BEFORE DELETE ON "kozane_action_capture_effect" BEGIN
 SELECT CASE WHEN NOT (EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id JOIN action_effect_set e ON e.id=c.effect_set_id AND e.root_id=c.root_id AND e.complete=1 WHERE c.singleton=1 AND c.action_id IS NULL AND s.action_id IS NULL AND s.phase='publication')) THEN RAISE(ABORT,'Captured effects are append-only until publication') END;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_glue_I" BEFORE INSERT ON "glue"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'glue','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_glue_U" BEFORE UPDATE ON "glue"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'glue','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_glue_D" BEFORE DELETE ON "glue"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'glue','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_namespace_I" BEFORE INSERT ON "namespace"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'namespace','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'is_default',CASE typeof(NEW."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."is_default"), 0, CASE WHEN atan2(NEW."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."is_default"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_namespace_U" BEFORE UPDATE ON "namespace"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'namespace','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'is_default',CASE typeof(OLD."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."is_default"), 0, CASE WHEN atan2(OLD."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."is_default"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'is_default',CASE typeof(NEW."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."is_default"), 0, CASE WHEN atan2(NEW."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."is_default"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_namespace_D" BEFORE DELETE ON "namespace"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'namespace','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'is_default',CASE typeof(OLD."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."is_default"), 0, CASE WHEN atan2(OLD."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."is_default"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_I" BEFORE INSERT ON "scope"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_U" BEFORE UPDATE ON "scope"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_D" BEFORE DELETE ON "scope"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_inventory_I" BEFORE INSERT ON "inventory"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'inventory','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_inventory_U" BEFORE UPDATE ON "inventory"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'inventory','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_inventory_D" BEFORE DELETE ON "inventory"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'inventory','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_layer_I" BEFORE INSERT ON "layer"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'layer','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'position',CASE typeof(NEW."position")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."position" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."position") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."position"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."position"), 0, CASE WHEN atan2(NEW."position",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."position" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."position"))) END,'is_default',CASE typeof(NEW."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."is_default"), 0, CASE WHEN atan2(NEW."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."is_default"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_layer_U" BEFORE UPDATE ON "layer"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'layer','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'position',CASE typeof(OLD."position")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."position" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."position") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."position"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."position"), 0, CASE WHEN atan2(OLD."position",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."position" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."position"))) END,'is_default',CASE typeof(OLD."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."is_default"), 0, CASE WHEN atan2(OLD."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."is_default"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'position',CASE typeof(NEW."position")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."position" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."position") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."position"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."position"), 0, CASE WHEN atan2(NEW."position",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."position" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."position"))) END,'is_default',CASE typeof(NEW."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."is_default"), 0, CASE WHEN atan2(NEW."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."is_default"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_layer_D" BEFORE DELETE ON "layer"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'layer','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'position',CASE typeof(OLD."position")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."position" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."position") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."position"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."position"), 0, CASE WHEN atan2(OLD."position",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."position" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."position"))) END,'is_default',CASE typeof(OLD."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."is_default"), 0, CASE WHEN atan2(OLD."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."is_default"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_partition_I" BEFORE INSERT ON "partition"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'partition','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'is_default',CASE typeof(NEW."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."is_default"), 0, CASE WHEN atan2(NEW."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."is_default"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_partition_U" BEFORE UPDATE ON "partition"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'partition','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'is_default',CASE typeof(OLD."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."is_default"), 0, CASE WHEN atan2(OLD."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."is_default"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'is_default',CASE typeof(NEW."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."is_default"), 0, CASE WHEN atan2(NEW."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."is_default"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_partition_D" BEFORE DELETE ON "partition"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'partition','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'is_default',CASE typeof(OLD."is_default")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."is_default" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."is_default") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."is_default"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."is_default"), 0, CASE WHEN atan2(OLD."is_default",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."is_default" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."is_default"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_area_I" BEFORE INSERT ON "scope_area"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope_area','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END,'width',CASE typeof(NEW."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."width"), 0, CASE WHEN atan2(NEW."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."width"))) END,'height',CASE typeof(NEW."height")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."height" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."height") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."height"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."height"), 0, CASE WHEN atan2(NEW."height",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."height" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."height"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_area_U" BEFORE UPDATE ON "scope_area"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope_area','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END,'width',CASE typeof(OLD."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."width"), 0, CASE WHEN atan2(OLD."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."width"))) END,'height',CASE typeof(OLD."height")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."height" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."height") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."height"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."height"), 0, CASE WHEN atan2(OLD."height",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."height" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."height"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END,'width',CASE typeof(NEW."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."width"), 0, CASE WHEN atan2(NEW."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."width"))) END,'height',CASE typeof(NEW."height")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."height" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."height") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."height"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."height"), 0, CASE WHEN atan2(NEW."height",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."height" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."height"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_area_D" BEFORE DELETE ON "scope_area"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope_area','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END,'width',CASE typeof(OLD."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."width"), 0, CASE WHEN atan2(OLD."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."width"))) END,'height',CASE typeof(OLD."height")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."height" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."height") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."height"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."height"), 0, CASE WHEN atan2(OLD."height",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."height" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."height"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_taskspace_I" BEFORE INSERT ON "taskspace"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'taskspace','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'created_at',CASE typeof(NEW."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."created_at"), 0, CASE WHEN atan2(NEW."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."created_at"))) END,'updated_at',CASE typeof(NEW."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."updated_at"), 0, CASE WHEN atan2(NEW."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."updated_at"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_taskspace_U" BEFORE UPDATE ON "taskspace"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'taskspace','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'created_at',CASE typeof(OLD."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."created_at"), 0, CASE WHEN atan2(OLD."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."created_at"))) END,'updated_at',CASE typeof(OLD."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."updated_at"), 0, CASE WHEN atan2(OLD."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."updated_at"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'name',CASE typeof(NEW."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."name"), 0, CASE WHEN atan2(NEW."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."name"))) END,'created_at',CASE typeof(NEW."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."created_at"), 0, CASE WHEN atan2(NEW."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."created_at"))) END,'updated_at',CASE typeof(NEW."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."updated_at"), 0, CASE WHEN atan2(NEW."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."updated_at"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_taskspace_D" BEFORE DELETE ON "taskspace"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'taskspace','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'name',CASE typeof(OLD."name")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."name" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."name") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."name"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."name"), 0, CASE WHEN atan2(OLD."name",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."name" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."name"))) END,'created_at',CASE typeof(OLD."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."created_at"), 0, CASE WHEN atan2(OLD."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."created_at"))) END,'updated_at',CASE typeof(OLD."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."updated_at"), 0, CASE WHEN atan2(OLD."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."updated_at"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_warp_I" BEFORE INSERT ON "warp"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'warp','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_warp_U" BEFORE UPDATE ON "warp"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'warp','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'namespace_id',CASE typeof(NEW."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."namespace_id"), 0, CASE WHEN atan2(NEW."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."namespace_id"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_warp_D" BEFORE DELETE ON "warp"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'warp','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'namespace_id',CASE typeof(OLD."namespace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."namespace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."namespace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."namespace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."namespace_id"), 0, CASE WHEN atan2(OLD."namespace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."namespace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."namespace_id"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_card_I" BEFORE INSERT ON "card"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'card','I',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),NULL,json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'partition_id',CASE typeof(NEW."partition_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."partition_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."partition_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."partition_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."partition_id"), 0, CASE WHEN atan2(NEW."partition_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."partition_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."partition_id"))) END,'layer_id',CASE typeof(NEW."layer_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."layer_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."layer_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."layer_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."layer_id"), 0, CASE WHEN atan2(NEW."layer_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."layer_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."layer_id"))) END,'taskspace_id',CASE typeof(NEW."taskspace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."taskspace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."taskspace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."taskspace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."taskspace_id"), 0, CASE WHEN atan2(NEW."taskspace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."taskspace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."taskspace_id"))) END,'content',CASE typeof(NEW."content")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."content" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."content") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."content"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."content"), 0, CASE WHEN atan2(NEW."content",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."content" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."content"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END,'z_index',CASE typeof(NEW."z_index")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."z_index" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."z_index") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."z_index"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."z_index"), 0, CASE WHEN atan2(NEW."z_index",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."z_index" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."z_index"))) END,'width',CASE typeof(NEW."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."width"), 0, CASE WHEN atan2(NEW."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."width"))) END,'created_at',CASE typeof(NEW."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."created_at"), 0, CASE WHEN atan2(NEW."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."created_at"))) END,'updated_at',CASE typeof(NEW."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."updated_at"), 0, CASE WHEN atan2(NEW."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."updated_at"))) END,'inventory_id',CASE typeof(NEW."inventory_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."inventory_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."inventory_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."inventory_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."inventory_id"), 0, CASE WHEN atan2(NEW."inventory_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."inventory_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."inventory_id"))) END,'inventory_slot',CASE typeof(NEW."inventory_slot")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."inventory_slot" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."inventory_slot") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."inventory_slot"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."inventory_slot"), 0, CASE WHEN atan2(NEW."inventory_slot",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."inventory_slot" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."inventory_slot"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_card_U" BEFORE UPDATE ON "card"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."id" IS NOT NEW."id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'card','U',json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'partition_id',CASE typeof(OLD."partition_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."partition_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."partition_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."partition_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."partition_id"), 0, CASE WHEN atan2(OLD."partition_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."partition_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."partition_id"))) END,'layer_id',CASE typeof(OLD."layer_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."layer_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."layer_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."layer_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."layer_id"), 0, CASE WHEN atan2(OLD."layer_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."layer_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."layer_id"))) END,'taskspace_id',CASE typeof(OLD."taskspace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."taskspace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."taskspace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."taskspace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."taskspace_id"), 0, CASE WHEN atan2(OLD."taskspace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."taskspace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."taskspace_id"))) END,'content',CASE typeof(OLD."content")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."content" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."content") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."content"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."content"), 0, CASE WHEN atan2(OLD."content",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."content" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."content"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END,'z_index',CASE typeof(OLD."z_index")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."z_index" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."z_index") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."z_index"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."z_index"), 0, CASE WHEN atan2(OLD."z_index",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."z_index" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."z_index"))) END,'width',CASE typeof(OLD."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."width"), 0, CASE WHEN atan2(OLD."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."width"))) END,'created_at',CASE typeof(OLD."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."created_at"), 0, CASE WHEN atan2(OLD."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."created_at"))) END,'updated_at',CASE typeof(OLD."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."updated_at"), 0, CASE WHEN atan2(OLD."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."updated_at"))) END,'inventory_id',CASE typeof(OLD."inventory_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."inventory_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."inventory_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."inventory_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."inventory_id"), 0, CASE WHEN atan2(OLD."inventory_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."inventory_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."inventory_id"))) END,'inventory_slot',CASE typeof(OLD."inventory_slot")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."inventory_slot" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."inventory_slot") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."inventory_slot"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."inventory_slot"), 0, CASE WHEN atan2(OLD."inventory_slot",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."inventory_slot" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."inventory_slot"))) END),json_object('id',CASE typeof(NEW."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."id"), 0, CASE WHEN atan2(NEW."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."id"))) END,'partition_id',CASE typeof(NEW."partition_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."partition_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."partition_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."partition_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."partition_id"), 0, CASE WHEN atan2(NEW."partition_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."partition_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."partition_id"))) END,'layer_id',CASE typeof(NEW."layer_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."layer_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."layer_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."layer_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."layer_id"), 0, CASE WHEN atan2(NEW."layer_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."layer_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."layer_id"))) END,'taskspace_id',CASE typeof(NEW."taskspace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."taskspace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."taskspace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."taskspace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."taskspace_id"), 0, CASE WHEN atan2(NEW."taskspace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."taskspace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."taskspace_id"))) END,'content',CASE typeof(NEW."content")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."content" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."content") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."content"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."content"), 0, CASE WHEN atan2(NEW."content",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."content" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."content"))) END,'pos_x',CASE typeof(NEW."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_x"), 0, CASE WHEN atan2(NEW."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_x"))) END,'pos_y',CASE typeof(NEW."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."pos_y"), 0, CASE WHEN atan2(NEW."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."pos_y"))) END,'z_index',CASE typeof(NEW."z_index")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."z_index" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."z_index") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."z_index"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."z_index"), 0, CASE WHEN atan2(NEW."z_index",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."z_index" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."z_index"))) END,'width',CASE typeof(NEW."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."width"), 0, CASE WHEN atan2(NEW."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."width"))) END,'created_at',CASE typeof(NEW."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."created_at"), 0, CASE WHEN atan2(NEW."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."created_at"))) END,'updated_at',CASE typeof(NEW."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."updated_at"), 0, CASE WHEN atan2(NEW."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."updated_at"))) END,'inventory_id',CASE typeof(NEW."inventory_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."inventory_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."inventory_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."inventory_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."inventory_id"), 0, CASE WHEN atan2(NEW."inventory_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."inventory_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."inventory_id"))) END,'inventory_slot',CASE typeof(NEW."inventory_slot")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."inventory_slot" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."inventory_slot") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."inventory_slot"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."inventory_slot"), 0, CASE WHEN atan2(NEW."inventory_slot",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."inventory_slot" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."inventory_slot"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_card_D" BEFORE DELETE ON "card"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'card','D',json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END),json_object('id',CASE typeof(OLD."id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."id"), 0, CASE WHEN atan2(OLD."id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."id"))) END,'partition_id',CASE typeof(OLD."partition_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."partition_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."partition_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."partition_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."partition_id"), 0, CASE WHEN atan2(OLD."partition_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."partition_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."partition_id"))) END,'layer_id',CASE typeof(OLD."layer_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."layer_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."layer_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."layer_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."layer_id"), 0, CASE WHEN atan2(OLD."layer_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."layer_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."layer_id"))) END,'taskspace_id',CASE typeof(OLD."taskspace_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."taskspace_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."taskspace_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."taskspace_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."taskspace_id"), 0, CASE WHEN atan2(OLD."taskspace_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."taskspace_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."taskspace_id"))) END,'content',CASE typeof(OLD."content")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."content" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."content") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."content"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."content"), 0, CASE WHEN atan2(OLD."content",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."content" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."content"))) END,'pos_x',CASE typeof(OLD."pos_x")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_x" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_x") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_x"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_x"), 0, CASE WHEN atan2(OLD."pos_x",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_x" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_x"))) END,'pos_y',CASE typeof(OLD."pos_y")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."pos_y" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."pos_y") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."pos_y"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."pos_y"), 0, CASE WHEN atan2(OLD."pos_y",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."pos_y" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."pos_y"))) END,'z_index',CASE typeof(OLD."z_index")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."z_index" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."z_index") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."z_index"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."z_index"), 0, CASE WHEN atan2(OLD."z_index",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."z_index" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."z_index"))) END,'width',CASE typeof(OLD."width")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."width" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."width") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."width"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."width"), 0, CASE WHEN atan2(OLD."width",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."width" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."width"))) END,'created_at',CASE typeof(OLD."created_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."created_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."created_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."created_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."created_at"), 0, CASE WHEN atan2(OLD."created_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."created_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."created_at"))) END,'updated_at',CASE typeof(OLD."updated_at")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."updated_at" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."updated_at") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."updated_at"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."updated_at"), 0, CASE WHEN atan2(OLD."updated_at",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."updated_at" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."updated_at"))) END,'inventory_id',CASE typeof(OLD."inventory_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."inventory_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."inventory_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."inventory_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."inventory_id"), 0, CASE WHEN atan2(OLD."inventory_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."inventory_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."inventory_id"))) END,'inventory_slot',CASE typeof(OLD."inventory_slot")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."inventory_slot" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."inventory_slot") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."inventory_slot"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."inventory_slot"), 0, CASE WHEN atan2(OLD."inventory_slot",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."inventory_slot" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."inventory_slot"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_glue_rel_I" BEFORE INSERT ON "glue_rel"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'glue_rel','I',json_object('card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END),NULL,json_object('glue_id',CASE typeof(NEW."glue_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."glue_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."glue_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."glue_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."glue_id"), 0, CASE WHEN atan2(NEW."glue_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."glue_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."glue_id"))) END,'card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_glue_rel_U" BEFORE UPDATE ON "glue_rel"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."card_id" IS NOT NEW."card_id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'glue_rel','U',json_object('card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END),json_object('glue_id',CASE typeof(OLD."glue_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."glue_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."glue_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."glue_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."glue_id"), 0, CASE WHEN atan2(OLD."glue_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."glue_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."glue_id"))) END,'card_id',CASE typeof(OLD."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."card_id"), 0, CASE WHEN atan2(OLD."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."card_id"))) END),json_object('glue_id',CASE typeof(NEW."glue_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."glue_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."glue_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."glue_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."glue_id"), 0, CASE WHEN atan2(NEW."glue_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."glue_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."glue_id"))) END,'card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_glue_rel_D" BEFORE DELETE ON "glue_rel"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'glue_rel','D',json_object('card_id',CASE typeof(OLD."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."card_id"), 0, CASE WHEN atan2(OLD."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."card_id"))) END),json_object('glue_id',CASE typeof(OLD."glue_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."glue_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."glue_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."glue_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."glue_id"), 0, CASE WHEN atan2(OLD."glue_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."glue_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."glue_id"))) END,'card_id',CASE typeof(OLD."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."card_id"), 0, CASE WHEN atan2(OLD."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."card_id"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_rel_I" BEFORE INSERT ON "scope_rel"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope_rel','I',json_object('scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END),NULL,json_object('scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_rel_U" BEFORE UPDATE ON "scope_rel"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 SELECT CASE WHEN OLD."scope_id" IS NOT NEW."scope_id" OR OLD."card_id" IS NOT NEW."card_id" THEN RAISE(ABORT,'Action capture refuses primary key changes') END;
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope_rel','U',json_object('scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END),json_object('scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'card_id',CASE typeof(OLD."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."card_id"), 0, CASE WHEN atan2(OLD."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."card_id"))) END),json_object('scope_id',CASE typeof(NEW."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."scope_id"), 0, CASE WHEN atan2(NEW."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."scope_id"))) END,'card_id',CASE typeof(NEW."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(NEW."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(NEW."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN NEW."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(NEW."card_id"), 0, CASE WHEN atan2(NEW."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(NEW."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(NEW."card_id"))) END) FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER "kozane_action_capture_scope_rel_D" BEFORE DELETE ON "scope_rel"
 WHEN (EXISTS(SELECT 1 FROM "kozane_action_capture_context") OR EXISTS(SELECT 1 FROM action_capture_scope)) AND EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND mode='record') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM "kozane_action_capture_context" c JOIN action_capture_scope s ON s.singleton=c.singleton AND s.root_id=c.root_id AND s.effect_set_id=c.effect_set_id AND s.action_id=c.action_id AND s.phase='handler' WHERE c.singleton=1 AND c.action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
 
 INSERT INTO "kozane_action_capture_effect" SELECT next_ord,action_id,execution_ord,'scope_rel','D',json_object('scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'card_id',CASE typeof(OLD."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."card_id"), 0, CASE WHEN atan2(OLD."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."card_id"))) END),json_object('scope_id',CASE typeof(OLD."scope_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."scope_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."scope_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."scope_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."scope_id"), 0, CASE WHEN atan2(OLD."scope_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."scope_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."scope_id"))) END,'card_id',CASE typeof(OLD."card_id")
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(OLD."card_id" AS TEXT))
    WHEN 'real' THEN json_array('real',(CASE WHEN abs(OLD."card_id") > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN OLD."card_id"<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(OLD."card_id"), 0, CASE WHEN atan2(OLD."card_id",-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END))
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(OLD."card_id" AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(OLD."card_id"))) END),NULL FROM "kozane_action_capture_context" WHERE singleton=1;
 UPDATE "kozane_action_capture_context" SET next_ord=next_ord+1 WHERE singleton=1;
END;
--> statement-breakpoint
DROP TRIGGER action_workspace_enrollment_admission;
--> statement-breakpoint
CREATE TRIGGER action_workspace_enrollment_admission BEFORE INSERT ON action_workspace_enrollment WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id WHERE b.mode='activate' AND t.state='prepared' AND json_extract(NEW.descriptor,'$.workspaceId')=json_extract(t.request,'$.identity.workspaceId') AND json_extract(NEW.descriptor,'$.deviceId')=json_extract(t.request,'$.identity.deviceId') AND json_extract(NEW.descriptor,'$.epochId')=json_extract(t.request,'$.identity.epochId'))) AND (EXISTS(SELECT 1 FROM action_workspace_enrollment) OR EXISTS(SELECT 1 FROM action) OR EXISTS(SELECT 1 FROM action_effect_set) OR EXISTS(SELECT 1 FROM action_execution) OR EXISTS(SELECT 1 FROM action_effect) OR EXISTS(SELECT 1 FROM action_capture_scope) OR EXISTS(SELECT 1 FROM recovery_write_block) OR EXISTS(SELECT 1 FROM recovery_epoch_activation) OR NOT EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND root_id IS NULL AND action_id IS NULL AND effect_set_id IS NULL AND next_ord=0 AND next_execution_ord=0 AND mode='record') OR EXISTS(SELECT 1 FROM "namespace") OR EXISTS(SELECT 1 FROM "partition") OR EXISTS(SELECT 1 FROM "layer") OR EXISTS(SELECT 1 FROM "taskspace") OR EXISTS(SELECT 1 FROM "card") OR EXISTS(SELECT 1 FROM "scope") OR EXISTS(SELECT 1 FROM "scope_area") OR EXISTS(SELECT 1 FROM "scope_rel") OR EXISTS(SELECT 1 FROM "glue") OR EXISTS(SELECT 1 FROM "glue_rel") OR EXISTS(SELECT 1 FROM "warp") OR EXISTS(SELECT 1 FROM "inventory") OR NEW.schema_ver<>49 OR json_extract(NEW.descriptor,'$.schemaId')<>'0049_persistent_action_capture' OR EXISTS(SELECT 1 FROM action_workspace_baseline) OR EXISTS(SELECT 1 FROM action_workspace_transition) OR EXISTS(SELECT 1 FROM action_workspace_boundary) OR EXISTS(SELECT 1 FROM action_workspace_selection) OR EXISTS(SELECT 1 FROM action_workspace_run_context) OR EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) OR EXISTS(SELECT 1 FROM kozane_action_capture_context) OR EXISTS(SELECT 1 FROM kozane_action_capture_effect) BEGIN SELECT RAISE(ABORT,'Action enrollment requires an empty workspace and clear capture state'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_namespace_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_namespace_insert BEFORE INSERT ON "namespace" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_namespace_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_namespace_update BEFORE UPDATE ON "namespace" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_namespace_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_namespace_delete BEFORE DELETE ON "namespace" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_partition_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_partition_insert BEFORE INSERT ON "partition" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_partition_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_partition_update BEFORE UPDATE ON "partition" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_partition_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_partition_delete BEFORE DELETE ON "partition" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_layer_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_layer_insert BEFORE INSERT ON "layer" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_layer_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_layer_update BEFORE UPDATE ON "layer" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_layer_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_layer_delete BEFORE DELETE ON "layer" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_taskspace_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_taskspace_insert BEFORE INSERT ON "taskspace" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_taskspace_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_taskspace_update BEFORE UPDATE ON "taskspace" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_taskspace_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_taskspace_delete BEFORE DELETE ON "taskspace" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_card_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_card_insert BEFORE INSERT ON "card" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_card_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_card_update BEFORE UPDATE ON "card" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_card_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_card_delete BEFORE DELETE ON "card" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_insert BEFORE INSERT ON "scope" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_update BEFORE UPDATE ON "scope" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_delete BEFORE DELETE ON "scope" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_area_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_area_insert BEFORE INSERT ON "scope_area" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_area_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_area_update BEFORE UPDATE ON "scope_area" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_area_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_area_delete BEFORE DELETE ON "scope_area" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_rel_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_rel_insert BEFORE INSERT ON "scope_rel" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_rel_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_rel_update BEFORE UPDATE ON "scope_rel" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_scope_rel_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_scope_rel_delete BEFORE DELETE ON "scope_rel" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_glue_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_glue_insert BEFORE INSERT ON "glue" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_glue_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_glue_update BEFORE UPDATE ON "glue" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_glue_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_glue_delete BEFORE DELETE ON "glue" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_glue_rel_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_glue_rel_insert BEFORE INSERT ON "glue_rel" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_glue_rel_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_glue_rel_update BEFORE UPDATE ON "glue_rel" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_glue_rel_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_glue_rel_delete BEFORE DELETE ON "glue_rel" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_warp_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_warp_insert BEFORE INSERT ON "warp" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_warp_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_warp_update BEFORE UPDATE ON "warp" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_warp_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_warp_delete BEFORE DELETE ON "warp" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_inventory_insert;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_inventory_insert BEFORE INSERT ON "inventory" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_inventory_update;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_inventory_update BEFORE UPDATE ON "inventory" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
--> statement-breakpoint
DROP TRIGGER action_workspace_guard_inventory_delete;
--> statement-breakpoint
CREATE TRIGGER action_workspace_guard_inventory_delete BEFORE DELETE ON "inventory" WHEN NOT (EXISTS(SELECT 1 FROM action_workspace_boundary b JOIN action_workspace_transition t ON t.id=b.transition_id JOIN action_context c ON c.singleton=b.singleton WHERE t.state<>'completed' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND c.next_ord=0 AND c.next_execution_ord=0 AND ((b.mode='migrate' AND c.mode='migrate' AND b.batch=t.next_batch AND json_type(t.request,'$.batches['||b.batch||']')='text') OR (b.mode='restore' AND c.mode='restore' AND json_extract(t.request,'$.kind')='restore')))) AND (EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed') OR (EXISTS(SELECT 1 FROM action_workspace_enrollment) AND NOT EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR ((EXISTS(SELECT 1 FROM local_recovery_installation) OR EXISTS(SELECT 1 FROM shared_recovery_installation) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation)) AND NOT ((EXISTS(SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton WHERE c.phase='handler' AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver) OR EXISTS(SELECT 1 FROM action_workspace_enrollment e JOIN action_capture_scope c ON c.singleton=e.singleton WHERE c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver)) OR EXISTS(SELECT 1 FROM action_capture_scope c JOIN action_context x ON x.singleton=c.singleton WHERE c.phase='publication' AND c.schema_ver=49 AND x.mode='restore' AND x.root_id IS NULL AND x.action_id IS NULL AND x.effect_set_id IS NULL AND x.next_ord=0 AND x.next_execution_ord=0 AND (EXISTS(SELECT 1 FROM local_recovery_installation i WHERE c.device_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.deviceId') AND c.epoch_id=json_extract(i.descriptor,'$.runAssetCheckpoint.binding.localCheckpoint.identity.epochId')) OR EXISTS(SELECT 1 FROM shared_only_recovery_installation i WHERE c.device_id=json_extract(i.destination_identity,'$.deviceId') AND c.epoch_id=json_extract(i.destination_identity,'$.epochId'))))))) BEGIN SELECT RAISE(ABORT,'Enrolled workspace requires stamped capture or its owning maintenance boundary'); END;
