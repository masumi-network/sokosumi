"use server";

import type { ReactNode } from "react";
import { z } from "zod";

import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";
import { readListQuery } from "./list-query";
import { ThreadList } from "./thread-list";

const schema = z.object({
  mailboxId: z.uuid(),
  query: z.string().max(2_000),
});

/** The drawn list for beside a page opened by its address; `null` without access. */
export const loadThreadListAction = withSession<
  AuthenticatedRequest & z.infer<typeof schema>,
  ReactNode
>(async (params) => {
  const { mailboxId, query } = schema.parse(params);
  return ThreadList({
    mailboxId,
    ...readListQuery(Object.fromEntries(new URLSearchParams(query))),
    beside: true,
  });
});
