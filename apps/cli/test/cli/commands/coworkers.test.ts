import assert from "node:assert/strict";
import { test } from "vitest";
import {
  type CoreHttpClient,
  createApiError,
} from "../../../src/api/http-client.js";
import { runCoworkersCommand } from "../../../src/cli/commands/coworkers.js";

function clientWith(response: unknown): CoreHttpClient {
  return {
    get: async <T>() => response as T,
    post: async <T>() => response as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => response as T,
  };
}

test("coworkers list emits JSON and applies search/limit", async () => {
  const output: string[] = [];
  await runCoworkersCommand({
    client: clientWith({
      data: [
        { id: "cw-1", name: "Research", capabilities: ["tasks"] },
        { id: "cw-2", name: "Writer", capabilities: ["chat"] },
      ],
    }),
    stdout: { write: (value) => output.push(value) },
    json: true,
    options: { search: "research", limit: "1" },
  });
  const parsed = JSON.parse(output.join(""));
  assert.equal(parsed.coworkers.length, 1);
  assert.equal(parsed.coworkers[0].id, "cw-1");
  assert.equal(parsed.coworkers[0].name, "Research");
});

test("coworkers register creates and connects the coworker to the selected workspace", async () => {
  const calls: { path: string; body: unknown }[] = [];
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/vendors/me")) {
        return { data: [{ id: "vendor-1", name: "Acme", role: "admin" }] } as T;
      }
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      return { data: {} } as T;
    },
    post: async <T>(path: string, body: unknown) => {
      calls.push({ path, body });
      if (path.endsWith("/workspace-access")) {
        return {
          data: {
            id: "access-1",
            coworkerId: "cw-1",
            workspaceId: "workspace-1",
            status: "GRANTED",
          },
        } as T;
      }
      return {
        data: { id: "cw-1", name: "Ops Agent", capabilities: ["tasks"] },
      } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };
  const output: string[] = [];

  await runCoworkersCommand({
    client,
    stdout: { write: (value) => output.push(value) },
    json: true,
    subcommand: "register",
    target: "preprod",
    options: {
      name: "Ops Agent",
      "vendor-id": "vendor-1",
      "workspace-id": "org-1",
      capability: "tasks",
    },
  });

  assert.deepEqual(calls, [
    {
      path: "/v1/coworkers",
      body: {
        vendorId: "vendor-1",
        name: "Ops Agent",
        capabilities: ["tasks"],
      },
    },
    {
      path: "/v1/coworkers/cw-1/workspace-access",
      body: { organizationId: "org-1" },
    },
  ]);
  const parsed = JSON.parse(output.join(""));
  assert.equal(parsed.coworker.id, "cw-1");
  assert.equal(parsed.coworker.name, "Ops Agent");
  assert.deepEqual(parsed.coworker.capabilities, ["tasks"]);
  assert.equal(parsed.workspaceAccess.status, "GRANTED");
});

test("ordinary developer gets organizer instructions when Core denies Coworker creation", async () => {
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.endsWith("/organizations"))
        return { data: [{ id: "org-1", role: "member" }] } as T;
      if (path.endsWith("/vendors/me"))
        return { data: [{ id: "vendor-1", role: "admin" }] } as T;
      throw new Error(`Unexpected GET ${path}`);
    },
    post: async (path: string) => {
      assert.equal(path, "/v1/coworkers");
      throw createApiError(403, {
        error: "Forbidden",
        message: "Admin access required",
      });
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({}) as T,
  };

  await assert.rejects(
    runCoworkersCommand({
      client,
      stdout: { write() {} },
      subcommand: "register",
      target: "preprod",
      options: {
        name: "Ops Agent",
        "vendor-id": "vendor-1",
        "workspace-id": "org-1",
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /platform admin/);
      assert.match(error.message, /organizer/);
      assert.match(error.message, /vendor-1/);
      assert.match(error.message, /coworkers connect/);
      assert.match(error.message, /coworkers api-key/);
      assert.match(error.message, /auth whoami/);
      return true;
    },
  );
});

test("API key failure keeps the created Coworker ID for recovery", async () => {
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path === "/v1/users/me")
        return {
          data: { id: "admin-1", email: "admin@example.com", role: "admin" },
        } as T;
      if (path.endsWith("/organizations"))
        return { data: [{ id: "org-1", role: "owner" }] } as T;
      if (path.endsWith("/vendors/me"))
        return { data: [{ id: "vendor-1", role: "admin" }] } as T;
      throw new Error(`Unexpected GET ${path}`);
    },
    post: async <T>(path: string) => {
      if (path === "/v1/coworkers")
        return { data: { id: "cw-1", name: "Ops Agent" } } as T;
      if (path.endsWith("/workspace-access"))
        return {
          data: {
            id: "access-1",
            coworkerId: "cw-1",
            workspaceId: "workspace-1",
            status: "GRANTED",
          },
        } as T;
      if (path.endsWith("/api-keys"))
        throw new Error("Key service unavailable");
      throw new Error(`Unexpected POST ${path}`);
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({}) as T,
  };

  await assert.rejects(
    runCoworkersCommand({
      client,
      stdout: { write() {} },
      subcommand: "register",
      target: "preprod",
      options: {
        name: "Ops Agent",
        "vendor-id": "vendor-1",
        "workspace-id": "org-1",
        "create-api-key": true,
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Coworker cw-1/);
      assert.match(error.message, /coworkers api-key cw-1/);
      assert.match(error.message, /Do not register again/);
      return true;
    },
  );
});

test("coworkers register requires a selected member Workspace", async () => {
  let createCalled = false;
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      return { data: [{ id: "vendor-1", role: "admin" }] } as T;
    },
    post: async <T>(path: string) => {
      if (path === "/v1/coworkers") createCalled = true;
      return { data: {} } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };

  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "register",
        target: "preprod",
        options: {
          name: "Ops Agent",
          "vendor-id": "vendor-1",
          "workspace-id": "org-other",
        },
      }),
    /not in your organization memberships/,
  );
  assert.equal(createCalled, false);
});

test("pending workspace access returns the created Coworker without minting a key", async () => {
  const calls: string[] = [];
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      return { data: [{ id: "vendor-1", role: "admin" }] } as T;
    },
    post: async <T>(path: string) => {
      calls.push(path);
      if (path.endsWith("/workspace-access")) {
        return {
          data: {
            id: "access-1",
            coworkerId: "cw-1",
            workspaceId: "workspace-1",
            status: "PENDING",
          },
        } as T;
      }
      return { data: { id: "cw-1", name: "Ops Agent" } } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };

  const output: string[] = [];
  await runCoworkersCommand({
    client,
    stdout: {
      write(value) {
        output.push(value);
      },
    },
    json: true,
    subcommand: "register",
    target: "preprod",
    options: {
      name: "Ops Agent",
      "vendor-id": "vendor-1",
      "workspace-id": "org-1",
    },
  });
  const result = JSON.parse(output.join(""));
  assert.equal(result.coworker.id, "cw-1");
  assert.equal(result.workspaceAccess.id, "access-1");
  assert.equal(result.workspaceAccess.status, "PENDING");
  assert.equal(result.apiKey, null);
  assert.deepEqual(calls, [
    "/v1/coworkers",
    "/v1/coworkers/cw-1/workspace-access",
  ]);
});

test("coworkers connect grants access to an existing Coworker", async () => {
  const calls: { path: string; body: unknown }[] = [];
  const reads: string[] = [];
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      reads.push(path);
      if (path === "/v1/coworkers/cw-1?scope=owned") {
        return { data: { id: "cw-1", vendor: { id: "vendor-1" } } } as T;
      }
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      return { data: [{ id: "vendor-1", role: "admin" }] } as T;
    },
    post: async <T>(path: string, body: unknown) => {
      calls.push({ path, body });
      return {
        data: {
          id: "access-1",
          coworkerId: "cw-1",
          workspaceId: "workspace-1",
          status: "GRANTED",
        },
      } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };
  const output: string[] = [];

  await runCoworkersCommand({
    client,
    stdout: { write: (value) => output.push(value) },
    json: true,
    subcommand: "connect",
    positionalId: "cw-1",
    target: "preprod",
    options: { "vendor-id": "vendor-1", "workspace-id": "org-1" },
  });

  assert.deepEqual(calls, [
    {
      path: "/v1/coworkers/cw-1/workspace-access",
      body: { organizationId: "org-1" },
    },
  ]);
  assert.equal(JSON.parse(output.join("")).workspaceAccess.status, "GRANTED");
  assert.deepEqual(Object.keys(JSON.parse(output.join(""))).sort(), [
    "coworkerId",
    "workspaceAccess",
  ]);
  assert.deepEqual(reads, [
    "/v1/users/me/organizations",
    "/v1/vendors/me",
    "/v1/coworkers/cw-1?scope=owned",
  ]);
  output.length = 0;
  calls.length = 0;
  reads.length = 0;
  await runCoworkersCommand({
    client,
    stdout: { write: (value) => output.push(value) },
    subcommand: "connect",
    positionalId: "cw-1",
    target: "preprod",
    options: { "vendor-id": "vendor-1", "workspace-id": "org-1" },
  });
  assert.match(
    output.join(""),
    /Next: sokosumi --preprod workspaces check org-1/,
  );
  assert.match(
    output.join(""),
    /operator.*runtime key-import --coworker-id cw-1 --api-key-stdin/,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(reads, [
    "/v1/users/me/organizations",
    "/v1/vendors/me",
    "/v1/coworkers/cw-1?scope=owned",
  ]);
});

// V42, V47, V63: retain Core diagnostics and redact credentials in creation errors.
for (const subcommand of ["provision", "register"] as const) {
  for (const [status, message] of [
    [403, "Admin access required"],
    [403, "Organization membership required"],
    [409, "Coworker slug already exists"],
  ] as const) {
    test(`${subcommand} preserves ${status} ${message} without guessing the cause`, async () => {
      const errorBody = {
        error: status === 403 ? "Forbidden" : "Conflict",
        message,
        meta: { requestId: "request-1" },
        details: { apiKey: "sensitive-key" },
      };
      const failure = createApiError(status, errorBody);
      const originalMessage = failure.message;
      let writes = 0;
      const api: CoreHttpClient = {
        get: async <T>(path: string) => {
          if (path === "/v1/users/me")
            return {
              data: {
                id: "user-admin",
                email: "admin@example.com",
                role: "user,admin",
              },
            } as T;
          if (path.endsWith("/organizations"))
            return { data: [{ id: "org-1", role: "member" }] } as T;
          if (path.endsWith("/vendors/me"))
            return { data: [{ id: "vendor-1", role: "admin" }] } as T;
          throw new Error("Unexpected GET");
        },
        post: async () => {
          writes++;
          throw failure;
        },
        put: async () => {
          throw new Error("Unexpected PUT");
        },
        delete: async () => {
          throw new Error("Unexpected DELETE");
        },
        patch: async () => {
          throw new Error("Unexpected PATCH");
        },
      };
      await assert.rejects(
        runCoworkersCommand({
          client: api,
          stdout: {
            write() {
              throw new Error("Unexpected output");
            },
          },
          subcommand,
          target: "preprod",
          options: {
            name: "Agent",
            "vendor-id": "vendor-1",
            "workspace-id": subcommand === "register" ? "org-1" : undefined,
          },
        }),
        (error: unknown) => {
          assert.equal(error, failure);
          assert.ok(error instanceof Error);
          assert.equal("status" in error && error.status, status);
          assert.deepEqual("body" in error && error.body, {
            ...errorBody,
            details: { apiKey: "[REDACTED]" },
          });
          assert.ok(error.message.startsWith(originalMessage));
          assert.match(error.message, /request-1/);
          assert.doesNotMatch(error.message, /sensitive-key/);
          if (status === 403) assert.match(error.message, /auth whoami --json/);
          else assert.equal(error.message, originalMessage);
          if (message === "Admin access required")
            assert.match(error.message, /platform admin/);
          else assert.doesNotMatch(error.message, /platform admin|organizer/);
          return true;
        },
      );
      assert.equal(writes, 1);
    });
  }
}

// V85: the selected Vendor must own the Coworker before Workspace access changes.
for (const [label, vendor, message] of [
  [
    "a different Vendor",
    { id: "vendor-2" },
    /belongs to Vendor vendor-2.*selected vendor-1/,
  ],
  ["missing Vendor data", null, /could not verify.*Vendor/],
] as const) {
  test(`coworkers connect rejects ${label} before granting access`, async () => {
    let grants = 0;
    const client: CoreHttpClient = {
      get: async <T>(path: string) => {
        if (path.endsWith("/organizations"))
          return { data: [{ id: "org-1", role: "member" }] } as T;
        if (path.endsWith("/vendors/me"))
          return {
            data: [
              { id: "vendor-1", role: "admin" },
              { id: "vendor-2", role: "admin" },
            ],
          } as T;
        assert.equal(path, "/v1/coworkers/cw-1?scope=owned");
        return { data: { id: "cw-1", vendor } } as T;
      },
      post: async <T>() => {
        grants++;
        return {
          data: {
            id: "access-1",
            coworkerId: "cw-1",
            workspaceId: "workspace-1",
            status: "GRANTED",
          },
        } as T;
      },
      put: async () => {
        throw new Error("Unexpected PUT");
      },
      delete: async () => {
        throw new Error("Unexpected DELETE");
      },
      patch: async () => {
        throw new Error("Unexpected PATCH");
      },
    };
    await assert.rejects(
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "connect",
        positionalId: "cw-1",
        target: "preprod",
        options: { "vendor-id": "vendor-1", "workspace-id": "org-1" },
      }),
      message,
    );
    assert.equal(grants, 0);
  });
}

test("coworkers register rejects a missing vendor ID before Core request", async () => {
  let postCalled = false;
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      if (path.includes("/vendors/me")) {
        return { data: [{ id: "vendor-1", role: "admin" }] } as T;
      }
      return { data: {} } as T;
    },
    post: async <T>() => {
      postCalled = true;
      return { data: {} } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };

  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "register",
        target: "preprod",
        options: {
          name: "Ops Agent",
          "workspace-id": "org-1",
        },
      }),
    /vendor id is required/,
  );
  assert.equal(postCalled, false);
});

test("coworkers register blocks when no organization workspace exists", async () => {
  let postCalled = false;
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/organizations")) return { data: [] } as T;
      return { data: [{ id: "vendor-1", role: "admin" }] } as T;
    },
    post: async <T>() => {
      postCalled = true;
      return { data: {} } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };

  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "register",
        target: "preprod",
        options: {
          name: "Ops Agent",
          "vendor-id": "vendor-1",
          "workspace-id": "org-1",
        },
      }),
    /organization workspace/,
  );
  assert.equal(postCalled, false);
});

test("coworkers register rejects non-admin Vendor before Core create", async () => {
  let postCalled = false;
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      if (path.includes("/vendors/me")) {
        return {
          data: [{ id: "vendor-1", name: "Acme", role: "developer" }],
        } as T;
      }
      return { data: {} } as T;
    },
    post: async <T>() => {
      postCalled = true;
      return { data: {} } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };

  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "register",
        target: "preprod",
        options: {
          name: "Ops Agent",
          "vendor-id": "vendor-1",
          "workspace-id": "org-1",
        },
      }),
    /requires admin/,
  );
  assert.equal(postCalled, false);
});

test("coworkers register requires --vendor-id and does not create a Vendor", async () => {
  const posts: { path: string; body: unknown }[] = [];
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      return { data: [] } as T;
    },
    post: async <T>(path: string, body?: unknown) => {
      posts.push({ path, body });
      return { data: {} } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };

  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "register",
        target: "preprod",
        options: {
          name: "Ops Agent",
          "workspace-id": "org-1",
        },
      }),
    /vendor id is required/,
  );
  assert.equal(posts.length, 0);
});

test("coworkers api-key requires an id", async () => {
  await assert.rejects(
    () =>
      runCoworkersCommand({
        client: clientWith({ data: {} }),
        stdout: { write() {} },
        subcommand: "api-key",
      }),
    /coworker id is required/,
  );
  await assert.rejects(
    () =>
      runCoworkersCommand({
        client: clientWith({ data: {} }),
        stdout: { write() {} },
        subcommand: "api-key",
        options: { "coworker-id": "cw-1" },
      }),
    /coworker id is required/,
  );
});

test("coworkers update patches the coworker and returns it", async () => {
  let path = "";
  let body: unknown;
  const client: CoreHttpClient = {
    get: async <T>() => ({ data: {} }) as T,
    post: async <T>() => ({ data: {} }) as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>(requestPath: string, requestBody: unknown) => {
      path = requestPath;
      body = requestBody;
      return { data: { id: "cw-1", name: "Renamed" } } as T;
    },
  };
  const output: string[] = [];
  await runCoworkersCommand({
    client,
    stdout: { write: (value) => output.push(value) },
    json: true,
    subcommand: "update",
    positionalId: "cw-1",
    options: { name: "Renamed" },
  });
  assert.equal(path, "/v1/coworkers/cw-1");
  assert.deepEqual(body, { name: "Renamed" });
  const parsed = JSON.parse(output.join(""));
  assert.equal(parsed.coworker.id, "cw-1");
  assert.equal(parsed.coworker.name, "Renamed");
});

test("coworkers update requires an id and rejects a vendor id", async () => {
  const client = clientWith({ data: {} });
  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "update",
        options: { name: "x" },
      }),
    /coworker id is required/,
  );
  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "update",
        options: { "coworker-id": "cw-1", name: "x" },
      }),
    /coworker id is required/,
  );
  await assert.rejects(
    () =>
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "update",
        positionalId: "cw-1",
        options: { "vendor-id": "vendor-1" },
      }),
    /--vendor-id is only supported for/,
  );
});

test("coworkers api-key mints a key and returns the full token", async () => {
  let path = "";
  let body: { name?: unknown } | undefined;
  const client: CoreHttpClient = {
    get: async <T>() => ({ data: {} }) as T,
    post: async <T>(requestPath: string, requestBody: unknown) => {
      path = requestPath;
      body = requestBody as typeof body;
      return {
        data: { id: "key-1", name: "ci", token: "soko_secret_value" },
      } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };
  const output: string[] = [];
  await runCoworkersCommand({
    client,
    stdout: { write: (value) => output.push(value) },
    json: true,
    subcommand: "api-key",
    positionalId: "cw-1",
    options: { "api-key-name": "ci" },
  });
  assert.equal(path, "/v1/coworkers/cw-1/api-keys");
  assert.equal(body?.name, "ci");
  const parsed = JSON.parse(output.join(""));
  assert.equal(parsed.coworkerId, "cw-1");
  assert.equal(parsed.apiKey.name, "ci");
  assert.equal(parsed.apiKey.token, "soko_secret_value");
});

test("coworkers update sends the mapped multi-field payload", async () => {
  let path = "";
  let body: unknown;
  const client: CoreHttpClient = {
    get: async <T>() => ({ data: {} }) as T,
    post: async <T>() => ({ data: {} }) as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>(requestPath: string, requestBody: unknown) => {
      path = requestPath;
      body = requestBody;
      return { data: { id: "cw-1", name: "Ops" } } as T;
    },
  };
  await runCoworkersCommand({
    client,
    stdout: { write() {} },
    json: true,
    subcommand: "update",
    positionalId: "cw-1",
    options: {
      caption: "Ops",
      company: "Acme",
      url: "https://acme.test",
      "base-url": "https://x.test",
      description: "desc",
      priority: "5",
      capability: "tasks",
    },
  });
  assert.equal(path, "/v1/coworkers/cw-1");
  assert.deepEqual(body, {
    caption: "Ops",
    company: "Acme",
    url: "https://acme.test",
    baseURL: "https://x.test",
    description: "desc",
    priority: 5,
    capabilities: ["tasks"],
  });
});

test("coworkers update omits an empty name", async () => {
  let body: Record<string, unknown> | undefined;
  const client: CoreHttpClient = {
    get: async <T>() => ({ data: {} }) as T,
    post: async <T>() => ({ data: {} }) as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>(_path: string, requestBody: unknown) => {
      body = requestBody as Record<string, unknown>;
      return { data: { id: "cw-1" } } as T;
    },
  };
  await runCoworkersCommand({
    client,
    stdout: { write() {} },
    json: true,
    subcommand: "update",
    positionalId: "cw-1",
    options: { name: "", description: "kept" },
  });
  assert.equal("name" in (body ?? {}), false);
  assert.equal(body?.description, "kept");
});

test("coworkers api-key text output masks the token", async () => {
  const output: string[] = [];
  await runCoworkersCommand({
    client: clientWith({
      data: { id: "key-1", name: "ci", token: "soko_secret_value" },
    }),
    stdout: { write: (value) => output.push(value) },
    subcommand: "api-key",
    positionalId: "cw-1",
    options: { "api-key-name": "ci" },
  });
  const text = output.join("");
  assert.doesNotMatch(text, /soko_secret_value/);
  assert.match(text, /soko_sec\.\.alue/);
});

test("coworkers register --create-api-key mints and returns the key for a platform admin", async () => {
  const calls: { path: string; body: unknown }[] = [];
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      if (path === "/v1/users/me")
        return {
          data: { id: "admin-1", email: "admin@example.com", role: "admin" },
        } as T;
      if (path.includes("/vendors/me")) {
        return { data: [{ id: "vendor-1", name: "Acme", role: "admin" }] } as T;
      }
      if (path.includes("/organizations")) {
        return {
          data: [{ id: "org-1", name: "Acme Org", role: "owner" }],
        } as T;
      }
      return { data: {} } as T;
    },
    post: async <T>(path: string, body: unknown) => {
      calls.push({ path, body });
      if (path.endsWith("/api-keys"))
        return {
          data: { id: "key-1", name: "deploy", token: "soko_secret_value" },
        } as T;
      if (path.endsWith("/workspace-access")) {
        return {
          data: {
            id: "access-1",
            coworkerId: "cw-1",
            workspaceId: "workspace-1",
            status: "GRANTED",
          },
        } as T;
      }
      return {
        data: { id: "cw-1", name: "Ops", capabilities: ["tasks"] },
      } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({ data: {} }) as T,
  };
  const output: string[] = [];
  await runCoworkersCommand({
    client,
    stdout: { write: (value) => output.push(value) },
    json: true,
    subcommand: "register",
    target: "preprod",
    options: {
      name: "Ops",
      "vendor-id": "vendor-1",
      "workspace-id": "org-1",
      "create-api-key": true,
      "api-key-name": "deploy",
    },
  });
  assert.equal(calls[0]?.path, "/v1/coworkers");
  assert.equal(calls[1]?.path, "/v1/coworkers/cw-1/workspace-access");
  assert.equal(calls[2]?.path, "/v1/coworkers/cw-1/api-keys");
  const keyBody = calls[2]?.body;
  if (!keyBody || typeof keyBody !== "object" || !("name" in keyBody))
    throw new Error("api-key request body missing name");
  assert.equal(keyBody.name, "deploy");
  const parsed = JSON.parse(output.join(""));
  assert.equal(parsed.coworker.id, "cw-1");
  assert.equal(parsed.apiKey.token, "soko_secret_value");
});

function recordingClient(
  reply: Record<string, unknown> = {},
  identity = { id: "user-me", email: "me@example.com", role: "user" },
) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  const client: CoreHttpClient = {
    get: async <T>(path: string) => {
      writes.push({ method: "GET", path, body: undefined });
      return { data: identity } as T;
    },
    post: async <T>(path: string, body: unknown) => {
      writes.push({ method: "POST", path, body });
      return { data: { id: "key-1", token: "coworker_x", ...reply } } as T;
    },
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>(path: string, body: unknown) => {
      writes.push({ method: "PATCH", path, body });
      return { data: { id: "cw-1", ...reply } } as T;
    },
  };
  return { client, writes };
}

const DAY = 24 * 60 * 60 * 1000;
function daysAhead(iso: unknown): number {
  return Math.round((Date.parse(String(iso)) - Date.now()) / DAY);
}

test("coworkers api-key --chat-room-id makes a 30-day chat runtime key unless --key-days says longer", async () => {
  for (const [days, expected] of [
    [undefined, 30],
    ["90", 90],
    ["365", 365],
  ] as const) {
    const { client, writes } = recordingClient();
    await runCoworkersCommand({
      client,
      stdout: { write() {} },
      json: true,
      subcommand: "api-key",
      positionalId: "cw-1",
      options: {
        "chat-room-id": "room-1",
        ...(days && { "key-days": days }),
      },
    });
    assert.equal(writes[0]?.path, "/v1/coworkers/cw-1/api-keys");
    const body = writes[0]?.body as Record<string, unknown>;
    assert.equal(body.chatRoomId, "room-1");
    assert.equal(daysAhead(body.expiresAt), expected);
  }
});

test("coworkers api-key refuses a chat key past 365 days and two expiry flags, before Core", async () => {
  for (const [options, message] of [
    [{ "chat-room-id": "room-1", "key-days": "366" }, /at most 365 days/],
    [
      {
        "key-days": "10",
        "api-key-expires-at": "2027-01-01T00:00:00.000Z",
      },
      /not both/,
    ],
    [{ "chat-room-id": "" }, /--chat-room-id needs/],
  ] as const) {
    const { client, writes } = recordingClient();
    await assert.rejects(
      runCoworkersCommand({
        client,
        stdout: { write() {} },
        subcommand: "api-key",
        positionalId: "cw-1",
        options,
      }),
      message,
    );
    assert.deepEqual(writes, []);
  }
});

test("coworkers api-key keeps Task keys without expiry unless asked", async () => {
  const { client, writes } = recordingClient();
  await runCoworkersCommand({
    client,
    stdout: { write() {} },
    json: true,
    subcommand: "api-key",
    positionalId: "cw-1",
    options: {},
  });
  const body = writes[0]?.body as Record<string, unknown>;
  assert.equal(body.expiresAt, undefined);
  assert.equal("chatRoomId" in body, false);
});

test("coworkers update --chat-runtime-owner resolves me, passes an ID and clears with none", async () => {
  for (const [value, expected, reads] of [
    ["me", "user-me", 1],
    ["user-2", "user-2", 0],
    ["none", null, 0],
  ] as const) {
    const { client, writes } = recordingClient();
    await runCoworkersCommand({
      client,
      stdout: { write() {} },
      json: true,
      subcommand: "update",
      positionalId: "cw-1",
      options: { "chat-runtime-owner": value },
    });
    assert.equal(writes.filter((w) => w.method === "GET").length, reads);
    const patch = writes.find((w) => w.method === "PATCH");
    assert.equal(patch?.path, "/v1/coworkers/cw-1");
    assert.deepEqual(patch?.body, { chatRuntimeOwnerUserId: expected });
  }
});

test("coworkers provision refuses --chat-runtime-owner none", async () => {
  const { client, writes } = recordingClient();
  await assert.rejects(
    runCoworkersCommand({
      client,
      stdout: { write() {} },
      subcommand: "provision",
      options: {
        "vendor-id": "vendor-1",
        name: "Agent",
        "chat-runtime-owner": "none",
      },
    }),
    /only applies to an update/,
  );
  assert.deepEqual(writes, []);
});
