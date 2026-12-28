import { USER_NAME_MAX_LENGTH } from "@sokosumi/utils";

/** An account's name as a thread shows it: many times per answer, so bounded. */
export const shownName = (name: string) =>
  name.slice(0, USER_NAME_MAX_LENGTH).toWellFormed();
