import type { RequestHandler } from "./$types";
import { json } from "@sveltejs/kit";
import { removeTaskspace } from "$lib/server/taskspace-service/mutate";
import { apiHandler } from "$lib/server/http/api-handler.js";
export const DELETE: RequestHandler = apiHandler(async ({ locals, params }) =>
  json(await removeTaskspace(locals, params)),
);
