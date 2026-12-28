/**
 * What Better Auth's Prisma adapter stores in list and JSON columns today:
 * lists as native PostgreSQL arrays, JSON as a JSON *string* that holds the
 * serialized value, an explicit `null` included. Existing rows look like this, so an adapter or a Prisma
 * major that writes another form, or no longer reads this one, must fail here.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/lib/auth-stored-forms.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import prisma from "@/lib/db/prisma";
import { storedColumn } from "@/test/stored-column";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const clientId = randomUUID();
const resourceId = randomUUID();
const expiresAt = new Date("2027-01-01T00:00:00.000Z");

const LIST = ["openid", 'a "quoted", value', ""];
const STORED_LIST = '{openid,"a \\"quoted\\", value",""}';
const JSON_VALUE = { k: { n: "x" }, list: [1, null] };
const STORED_JSON = JSON.stringify(JSON.stringify(JSON_VALUE));

/** In creation order: later rows point at the client and the resource. */
const MODELS = [
  {
    model: "oauthClient",
    row: { clientId },
    lists: [
      "scopes",
      "clientCredentialsScopes",
      "contacts",
      "redirectUris",
      "postLogoutRedirectUris",
      "grantTypes",
      "responseTypes",
    ],
    json: ["metadata"],
  },
  {
    model: "oauthResource",
    row: { identifier: resourceId, name: "Stored forms" },
    lists: ["allowedScopes"],
    json: ["customClaims", "metadata"],
  },
  {
    model: "oauthClientResource",
    row: { clientId, resourceId },
    lists: [],
    json: ["metadata"],
  },
  {
    model: "oauthRefreshToken",
    row: { clientId, userId, token: randomUUID(), expiresAt },
    lists: ["scopes", "resources", "requestedUserInfoClaims"],
    json: ["confirmation"],
  },
  {
    model: "oauthAccessToken",
    row: { clientId, userId, token: randomUUID(), expiresAt },
    lists: ["scopes", "resources", "requestedUserInfoClaims"],
    json: ["confirmation"],
  },
  {
    model: "oauthConsent",
    row: { clientId, userId },
    lists: ["scopes", "resources", "requestedUserInfoClaims"],
    json: [],
  },
];

const each = (keys: readonly string[], value: unknown) =>
  Object.fromEntries(keys.map((key) => [key, value]));

describe.skipIf(!enabled)("Better Auth list and JSON columns", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Stored forms",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.oauthClient.deleteMany({ where: { clientId } });
    await prisma.oauthResource.deleteMany({
      where: { identifier: resourceId },
    });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("covers every list and JSON field Better Auth knows", async () => {
    const { tables } = await auth.$context;
    const found = Object.entries(tables).flatMap(([model, { fields }]) =>
      Object.entries(fields)
        .filter(([, { type }]) => type === "string[]" || type === "json")
        .map(([field, { type }]) => `${model}.${field} ${String(type)}`),
    );
    expect(found.sort()).toEqual(
      MODELS.flatMap(({ model, lists, json }) => [
        ...lists.map((field) => `${model}.${field} string[]`),
        ...json.map((field) => `${model}.${field} json`),
      ]).sort(),
    );
  });

  it.each(MODELS)(
    "stores $model's lists as arrays and its JSON as a string",
    async ({ model, row, lists, json }) => {
      const { adapter } = await auth.$context;
      const stored = async (id: string) =>
        Object.fromEntries(
          await Promise.all(
            [...lists, ...json].map(async (column) => [
              column,
              await storedColumn(sharedTable(model as never), column, id),
            ]),
          ),
        );
      const read = (id: string) =>
        adapter.findOne<Record<string, unknown>>({
          model,
          where: [{ field: "id", value: id }],
        });
      const values = { ...each(lists, LIST), ...each(json, JSON_VALUE) };
      const storedValues = {
        ...each(lists, STORED_LIST),
        ...each(json, STORED_JSON),
      };

      const { id } = await adapter.create<
        Record<string, unknown>,
        { id: string }
      >({ model, data: { ...row, ...values } });
      expect(await stored(id)).toEqual(storedValues);
      expect(await read(id)).toMatchObject(values);

      const update = (data: Record<string, unknown>) =>
        adapter.update({
          model,
          where: [{ field: "id", value: id }],
          update: data,
        });
      const emptied = { ...each(lists, []), ...each(json, null) };
      await update(emptied);
      expect(await stored(id)).toEqual({
        ...each(lists, "{}"),
        ...each(json, '"null"'),
      });
      expect(await read(id)).toMatchObject(emptied);

      await update(values);
      expect(await stored(id)).toEqual(storedValues);
      expect(await read(id)).toMatchObject(values);
    },
  );

  it("leaves a JSON field nobody set at SQL NULL", async () => {
    const { adapter } = await auth.$context;
    const { id } = await adapter.create<
      Record<string, unknown>,
      { id: string }
    >({
      model: "oauthRefreshToken",
      data: { clientId, userId, token: randomUUID(), expiresAt, scopes: LIST },
    });
    const table = sharedTable("oauthRefreshToken");
    expect(await storedColumn(table, "confirmation", id)).toBe("SQL NULL");
    expect(await storedColumn(table, "resources", id)).toBe("{}");
  });
});
