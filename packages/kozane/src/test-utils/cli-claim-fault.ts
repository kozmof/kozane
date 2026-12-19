/** Install SQL faults only after the real captured CLI creation commits and starts disk work. */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const fault = process.env.KOZANE_TEST_CLAIM_FAULT;
if (fault !== "compensation" && fault !== "confirmation")
  throw Error("Unknown claim fixture fault");
let injected = false;
function inject() {
  if (injected) return;
  injected = true;
  const database = new DatabaseSync(join(process.cwd(), ".kozane", "kozane.db"));
  try {
    database.exec(
      fault === "compensation"
        ? "CREATE TRIGGER reject_compensation BEFORE DELETE ON taskspace BEGIN SELECT RAISE(ABORT,'compensation refused'); END"
        : "CREATE TRIGGER interrupt_claim AFTER UPDATE ON local_file_operation WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN UPDATE local_file_operation SET created_at=created_at+1 WHERE id=NEW.id; END",
    );
  } finally {
    database.close();
  }
}
const mkdir = fs.mkdirSync;
fs.mkdirSync = ((...args: Parameters<typeof fs.mkdirSync>) => {
  if (fault === "compensation" && resolve(String(args[0])) === join(process.cwd(), "blocked"))
    inject();
  return mkdir(...args);
}) as typeof fs.mkdirSync;
const write = fs.writeFileSync;
fs.writeFileSync = (...args) => {
  if (
    fault === "compensation" &&
    resolve(dirname(String(args[0]))) === join(process.cwd(), "blocked")
  )
    inject();
  write(...args);
  if (fault === "confirmation" && basename(String(args[0])) === ".taskspace.json") inject();
};
syncBuiltinESMExports();
