import { stateRoot } from "./config.ts";

/** Run state lives in this machine's state directory for the project, never in the repository. */
export const databaseUrl = `file:${stateRoot}/factory.db`;


