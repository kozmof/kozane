import { it } from "vitest";
import { resumeInitialCapture } from "../../test-utils/image-crash-initialization.js";

it.each([
  ["initial-stage", "initial-stage-1-before-commit"],
  ["initial-stage", "initial-stage-1-committed"],
  ["initial-repair", "initial-repair-1-before-commit"],
  ["initial-repair", "initial-repair-1-committed"],
])("resumes initial capture after process death during %s at %s", resumeInitialCapture, 60000);
