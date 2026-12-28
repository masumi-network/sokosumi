import { expect } from "@playwright/test";

import { test } from "./fixtures.ts";

test("seeded page has a disposable Core session", async ({ signedInPage }) => {
  const session = await signedInPage.request.get(
    `${process.env.CORE_APP_BASE_URL}/auth/get-session`,
  );
  expect((await session.json())?.user?.email).toMatch(
    /^e2e-[\da-f-]+@sokosumi\.test$/,
  );
});
