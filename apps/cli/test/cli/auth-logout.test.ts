import assert from "node:assert/strict";
import { test } from "vitest";

import type { OAuthCredentials } from "../../src/auth/auth-manager.js";
import { runAuthLogout } from "../../src/cli/auth-logout.js";

const config = {
  target: "custom" as const,
  apiUrl: "https://api.example.test",
  authBaseUrl: "https://api.example.test/auth",
  clientId: "configured-client",
  clientSecret: "",
};

async function logout({
  read,
  respond = async () => Response.json(null),
}: {
  read: () => OAuthCredentials | null;
  respond?: () => Promise<Response>;
}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const requests: { url: string; body: Record<string, string> }[] = [];
  let cleared = false;
  const result = await runAuthLogout({
    config,
    authManager: {
      getCredentials: read,
      logout() {
        cleared = true;
      },
    },
    stdout: { write: (value) => stdout.push(value) },
    stderr: { write: (value) => stderr.push(value) },
    fetchImpl: async (url, init) => {
      assert.equal(cleared, true);
      requests.push({
        url: String(url),
        body: Object.fromEntries(new URLSearchParams(String(init?.body))),
      });
      return await respond();
    },
    json: true,
  });
  assert.equal(cleared, true);
  assert.deepEqual(result, { authenticated: false });
  assert.deepEqual(JSON.parse(stdout.join("")), result);
  return { requests, stderr: stderr.join("") };
}

test("auth logout revokes the refresh token with the client it was issued to", async () => {
  const { requests, stderr } = await logout({
    read: () => ({
      authToken: "access-secret",
      refreshToken: "refresh-secret",
      clientId: "issuing-client",
    }),
  });

  assert.deepEqual(requests, [
    {
      url: "https://api.example.test/auth/oauth2/revoke",
      body: {
        client_id: "issuing-client",
        token: "refresh-secret",
        token_type_hint: "refresh_token",
      },
    },
  ]);
  assert.equal(stderr, "");
});

test("auth logout revokes the access token when there is no refresh token", async () => {
  const { requests } = await logout({
    read: () => ({ authToken: "access-secret" }),
  });

  assert.deepEqual(requests[0]?.body, {
    client_id: "configured-client",
    token: "access-secret",
    token_type_hint: "access_token",
  });
});

test.each([
  ["is unreachable", () => Promise.reject(new TypeError("fetch failed"))],
  ["answers an error", async () => new Response("", { status: 503 })],
])(
  "auth logout still clears credentials when the server %s",
  async (_label, respond) => {
    const { stderr } = await logout({
      read: () => ({
        authToken: "access-secret",
        refreshToken: "refresh-secret",
      }),
      respond,
    });

    assert.match(stderr, /server did not confirm/);
    assert.doesNotMatch(stderr, /access-secret|refresh-secret/);
  },
);

test("auth logout clears a vault entry it cannot read", async () => {
  const { requests, stderr } = await logout({
    read: () => {
      throw new Error("vault entry is malformed");
    },
  });

  assert.deepEqual(requests, []);
  assert.match(stderr, /server did not confirm/);
});

test("auth logout sends nothing without a stored OAuth session", async () => {
  const { requests, stderr } = await logout({ read: () => null });

  assert.deepEqual(requests, []);
  assert.equal(stderr, "");
});
