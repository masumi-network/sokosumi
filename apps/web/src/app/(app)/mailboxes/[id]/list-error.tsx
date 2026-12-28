"use client";

import { catchError } from "next/error";

import MailboxesError from "../error";

/** Around the rows alone: the tabs and search above them stay usable. */
export const ListErrorBoundary = catchError((_props, { error, retry }) => (
  <MailboxesError error={error as Error} retry={retry} />
));
