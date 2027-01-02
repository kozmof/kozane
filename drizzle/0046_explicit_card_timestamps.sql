-- Migration 0019 remains part of historical epochs. New writes must not allocate a
-- wall clock inside a business trigger. Existing rows, including zero timestamps,
-- remain unchanged by this migration.
DROP TRIGGER `card_stamp_missing_timestamps`;
--> statement-breakpoint
-- Retain the trigger name so trusted restoration boundaries can suppress it when
-- loading historical rows. Restore and migrate modes preserve exact timestamp
-- storage without treating zero as a request to read the clock.
CREATE TRIGGER `card_stamp_missing_timestamps`
BEFORE INSERT ON `card`
WHEN NOT EXISTS (
  SELECT 1 FROM `action_context`
  WHERE `singleton` = 1 AND `mode` IN ('restore', 'migrate')
) AND (
  typeof(NEW.`created_at`) <> 'integer' OR NEW.`created_at` = 0 OR
  typeof(NEW.`updated_at`) <> 'integer' OR NEW.`updated_at` = 0
)
BEGIN
  SELECT RAISE(ABORT, 'card timestamps require explicit nonzero integer seconds');
END;
