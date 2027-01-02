import { it } from "vitest";
import { resumeInitialCapture } from "../../test-utils/image-crash-initialization.js";

it.each([
  ["initial-prepare", "initial-prepare-1-before-commit"],
  ["initial-prepare", "initial-prepare-1-committed"],
  ["initial-prepare", "initial-validation-read"],
  ["initial-prepare", "initial-prepare-2-before-commit"],
  ["initial-prepare", "initial-prepare-2-committed"],
  ["initial-activate", "initial-activate-1-before-commit"],
  ["initial-activate", "initial-activate-1-committed"],
])("resumes initial capture after process death during %s at %s", resumeInitialCapture, 60000);
