/**
 * Stop V8 from compiling in the background, so that `process.exit()` ends a finished command.
 *
 * On Node 24, and on Node 26 before 26.15.1, `process.exit()` waits for V8's background threads. A
 * background Sparkplug or Maglev compilation can itself wait for a garbage collection that only the
 * main thread can run. The command then prints its output and never ends.
 *
 * Maglev is turned off completely, because `--no-concurrent-recompilation` has no effect once Node
 * runs. TurboFan still optimizes long work, such as an import.
 *
 * Remove this when every supported Node version has the fix: https://github.com/nodejs/node/pull/66171
 */
import { setFlagsFromString } from "node:v8";

setFlagsFromString("--no-concurrent-sparkplug");
setFlagsFromString("--no-maglev");
