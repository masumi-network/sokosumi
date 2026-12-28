import { beforeEach, describe, expect, it, vi } from "vitest";

const zernioRequest = vi.hoisted(() => vi.fn());
vi.mock("@/clients/zernio.client", () => ({ zernioRequest }));

import { socialAccountChoiceId } from "@/helpers/social-account-choice";
import { connectZernioLinkedInAccount } from "./zernio-linkedin-connection.service";

const PROFILE = "0123456789abcdef01234567";
const ACCOUNT = "abcdef0123456789abcdef01";
const member = {
  id: "member-1",
  name: "Alice Doe",
  kind: "member",
  detail: null,
};
const acme = {
  id: "42",
  urn: "urn:li:organization:42",
  name: "Acme",
  kind: "organization",
  detail: "acme",
};
const signIn = { profileId: PROFILE, zernioConnectionId: "conn_1" };
const choiceOf = (externalAccountId: string) =>
  socialAccountChoiceId(`zernio:${PROFILE}`, externalAccountId);

function connection(
  options: unknown[],
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "conn_1",
    platform: "linkedin",
    profileId: PROFILE,
    status: "awaiting_selection",
    accountIds: [],
    options,
    ...overrides,
  };
}
const option = ({ urn: _urn, ...rest }: typeof acme) => rest;
const connected = connection([], {
  status: "connected",
  accountIds: [ACCOUNT],
  options: null,
});

describe("connectZernioLinkedInAccount", () => {
  beforeEach(() => zernioRequest.mockReset());

  it("asks which account when the person administers a Page, Pages first", async () => {
    zernioRequest.mockResolvedValueOnce(connection([member, option(acme)]));
    await expect(
      connectZernioLinkedInAccount({ ...signIn, pick: { offerChoice: true } }),
    ).rejects.toMatchObject({
      name: "SocialAccountChoiceRequiredError",
      choices: [
        {
          id: choiceOf("urn:li:organization:42"),
          name: "Acme",
          handle: "acme",
          kind: "page",
        },
        {
          id: choiceOf("member-1"),
          name: "Alice Doe",
          handle: null,
          kind: "profile",
        },
      ],
    });
    // Nothing is connected until the owner picked.
    expect(zernioRequest).toHaveBeenCalledTimes(1);
    expect(zernioRequest).toHaveBeenCalledWith("/connections/conn_1");
  });

  it.each(["12345", "urn:li:organization:12345"])(
    "normalizes organization %s while completing with the original option id",
    async (id) => {
      zernioRequest
        .mockResolvedValueOnce(connection([member, { ...option(acme), id }]))
        .mockResolvedValueOnce(connected)
        .mockResolvedValueOnce({
          id: ACCOUNT,
          platform: "linkedin",
          profileId: PROFILE,
          status: "connected",
          platformUserId: "12345",
          username: "acme",
          displayName: "Acme",
          profilePicture: "https://media.licdn.com/logo.png",
        });
      await expect(
        connectZernioLinkedInAccount({
          ...signIn,
          pick: {
            choiceId: choiceOf("urn:li:organization:12345"),
            offerChoice: true,
          },
        }),
      ).resolves.toEqual({
        connectedAccountId: "zernio:abcdef0123456789abcdef01",
        identity: {
          id: "urn:li:organization:12345",
          handle: "acme",
          displayName: "Acme",
          avatarUrl: "https://media.licdn.com/logo.png",
          subscriptionType: null,
        },
      });
      expect(zernioRequest).toHaveBeenCalledWith(
        "/connections/conn_1/complete",
        {
          method: "POST",
          body: { optionIds: [id] },
        },
      );
      expect(zernioRequest).toHaveBeenLastCalledWith(`/accounts/${ACCOUNT}`);
    },
  );

  it.each([
    ["alice", "alice"],
    [null, "Alice Doe"],
  ])("connects the only member with username %s", async (username, handle) => {
    zernioRequest
      .mockResolvedValueOnce(connection([member]))
      .mockResolvedValueOnce(connected)
      .mockResolvedValueOnce({
        id: ACCOUNT,
        platform: "linkedin",
        profileId: PROFILE,
        status: "connected",
        platformUserId: member.id,
        username,
        displayName: member.name,
      });
    const { identity } = await connectZernioLinkedInAccount({
      ...signIn,
      pick: { offerChoice: true },
    });
    expect(identity).toMatchObject({
      id: "member-1",
      handle,
      displayName: "Alice Doe",
    });
    expect(zernioRequest.mock.calls[1][1].body).toEqual({
      optionIds: ["member-1"],
    });
  });

  it.each([
    { id: "other" },
    { profileId: ACCOUNT },
    { accountIds: [ACCOUNT, PROFILE] },
    { status: "failed" },
  ])("rejects a mismatched completion %j", async (changes) => {
    zernioRequest
      .mockResolvedValueOnce(connection([member]))
      .mockResolvedValueOnce({ ...connected, ...changes });
    await expect(
      connectZernioLinkedInAccount({ ...signIn, pick: { offerChoice: true } }),
    ).rejects.toMatchObject({ status: 409 });
    expect(zernioRequest).toHaveBeenCalledTimes(2);
  });

  it("refuses a pick the sign-in does not reach, and a sign-in of another profile", async () => {
    zernioRequest.mockResolvedValueOnce(connection([member, option(acme)]));
    await expect(
      connectZernioLinkedInAccount({
        ...signIn,
        pick: { choiceId: choiceOf("urn:li:organization:999") },
      }),
    ).rejects.toMatchObject({ status: 409 });
    zernioRequest.mockResolvedValueOnce(
      connection([member, option(acme)], {
        profileId: "ffffffffffffffffffffffff",
      }),
    );
    await expect(
      connectZernioLinkedInAccount({
        ...signIn,
        pick: { choiceId: choiceOf(acme.urn) },
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(zernioRequest).toHaveBeenCalledTimes(2);
  });

  it("names each account by an id of this sign-in, never the provider's", async () => {
    zernioRequest.mockResolvedValueOnce(connection([member, option(acme)]));
    const error = await connectZernioLinkedInAccount({
      ...signIn,
      pick: { offerChoice: true },
    }).catch((caught: unknown) => caught);
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain("urn:li:organization:42");
    expect(serialized).not.toContain("member-1");
    // Another sign-in gives the same Page another id.
    expect(socialAccountChoiceId("zernio:other", acme.urn)).not.toBe(
      choiceOf(acme.urn),
    );
  });
});
