import sharp, { type Color } from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  fileProjectLink: { findFirst: vi.fn(), deleteMany: vi.fn() },
}));
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  unlink: vi.fn(),
  changeable: vi.fn(),
  pictureFileIds: vi.fn(),
  logoFileIds: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ default: db }));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  listCmoChangeablePictures: mocks.changeable,
  cmoBrandPictureFileIds: mocks.pictureFileIds,
  cmoOwnerLogoFileIds: mocks.logoFileIds,
}));
vi.mock("@/services/cmo-chat-picture.service", () => ({
  readDrivePicture: mocks.read,
  listCmoChatPictures: vi.fn(),
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive: async () => ({
    workspaceId: "ws-1",
    organizationId: "org-1",
    userId: "runner-1",
    projectId: "project-1",
  }),
  saveCusoProjectFile: mocks.save,
  unlinkCusoProjectFile: mocks.unlink,
}));

import {
  clearCmoOwnerLogo,
  MAX_OWNER_BRAND_PICTURES,
  removeCmoBrandPicture,
  saveCmoBrandPicture,
  setCmoOwnerLogo,
} from "./cmo-brand-picture.service";

const cuso = {
  projectId: "project-1",
  workspaceId: "ws-1",
  sokoBotId: "bot-1",
};
const ORG = "drive/organizations/org-1";
const mark = (color: string, background: Color) =>
  sharp({ create: { width: 200, height: 80, channels: 4, background } })
    .composite([
      {
        input: {
          create: {
            width: 80,
            height: 40,
            channels: 3,
            background: color,
          },
        },
      },
    ])
    .png()
    .toBuffer();
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

beforeEach(async () => {
  vi.resetAllMocks();
  db.fileProjectLink.findFirst.mockResolvedValue({
    resource: { sourceId: `${ORG}/Chat pictures/desk-x7Yq.png` },
  });
  mocks.read.mockResolvedValue(await mark("#112233", CLEAR));
  mocks.save.mockResolvedValue("saved-1");
  mocks.unlink.mockResolvedValue(true);
  mocks.changeable.mockResolvedValue({ pictures: [], logo: null });
  mocks.logoFileIds.mockResolvedValue([]);
});

/** The source is a picture of the Project; the file saved from it is not on it. */
function linkOfSavedFileFails() {
  db.fileProjectLink.findFirst.mockImplementation(
    async ({ where }: { where: { resourceId?: string } }) =>
      where.resourceId
        ? null
        : { resource: { sourceId: `${ORG}/Chat pictures/desk-x7Yq.png` } },
  );
}

/** Files whose Project link went without counting as taken out by the owner. */
const droppedLinks = () =>
  db.fileProjectLink.deleteMany.mock.calls.map(
    ([{ where }]) => where.resourceId.in,
  );

describe("saveCmoBrandPicture", () => {
  it("saves a JPEG under an owner name, described in any language", async () => {
    await saveCmoBrandPicture(cuso, {
      fileId: "sent-1",
      description: "Grüne Flasche / Tisch",
    });
    const [, target, body, type] = mocks.save.mock.calls[0] ?? [];
    expect(target.pathname).toMatch(
      /\/Brand research\/Pictures\/owner-[0-9a-f]{16}\.jpg$/,
    );
    expect(target.filename).toBe("Grüne Flasche Tisch.jpg");
    expect(type).toBe("image/jpeg");
    expect((await sharp(body).metadata()).format).toBe("jpeg");
    expect(mocks.unlink).not.toHaveBeenCalled();
  });

  it("takes out the old picture only after the new one is saved", async () => {
    mocks.pictureFileIds.mockResolvedValue(["old-1", "old-1-earlier"]);
    const order: string[] = [];
    mocks.save.mockImplementation(async () => {
      order.push("save");
      return "saved-1";
    });
    mocks.unlink.mockImplementation(async (_drive, id: string) => {
      order.push(id);
      return true;
    });
    const result = await saveCmoBrandPicture(cuso, {
      fileId: "sent-1",
      description: "Blue bottle",
      replacesFileId: "old-1",
    });
    expect(result.replaced).toBe(true);
    expect(order).toEqual(["save", "old-1"]);
    expect(droppedLinks()).toEqual([["old-1-earlier"]]);
  });

  it("keeps the old picture when the new one is not on the Project", async () => {
    mocks.pictureFileIds.mockResolvedValue(["old-1", "old-1-earlier"]);
    linkOfSavedFileFails();
    await expect(
      saveCmoBrandPicture(cuso, {
        fileId: "sent-1",
        description: "Blue bottle",
        replacesFileId: "old-1",
      }),
    ).rejects.toThrow("could not be saved");
    expect(mocks.unlink).not.toHaveBeenCalled();
    expect(droppedLinks()).toEqual([]);
  });

  it("refuses a file that is no picture of this Project", async () => {
    db.fileProjectLink.findFirst.mockResolvedValue(null);
    await expect(
      saveCmoBrandPicture(cuso, { fileId: "theirs", description: "A desk" }),
    ).rejects.toThrow("No PNG, JPEG or WebP picture of this Project");
    expect(db.fileProjectLink.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          state: "CONFIRMED",
        }),
      }),
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("changes nothing when the picture to replace is not a brand picture", async () => {
    mocks.pictureFileIds.mockResolvedValue([]);
    await expect(
      saveCmoBrandPicture(cuso, {
        fileId: "sent-1",
        description: "A desk",
        replacesFileId: "nope",
      }),
    ).rejects.toThrow("replacesFileId");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("refuses a white logo, which would be blank on a JPEG, but keeps a bright photo", async () => {
    const save = () =>
      saveCmoBrandPicture(cuso, {
        fileId: "sent-1",
        description: "White logo",
      });
    mocks.read.mockResolvedValue(await mark("#ffffff", CLEAR));
    await expect(save()).rejects.toThrow("use set_logo");
    expect(mocks.save).not.toHaveBeenCalled();

    mocks.read.mockResolvedValue(await mark("#ffffff", "#f0f0f0"));
    await expect(save()).resolves.toMatchObject({ fileId: "saved-1" });
  });

  it("only redescribes a picture the owner gave before", async () => {
    const pathname = `${ORG}/Brand research/Pictures/owner-abc.jpg`;
    db.fileProjectLink.findFirst.mockResolvedValue({
      resource: { sourceId: pathname },
    });
    await saveCmoBrandPicture(cuso, {
      fileId: "saved-1",
      description: "Better words",
    });
    expect(mocks.save.mock.calls[0]?.[1]).toEqual({
      pathname,
      filename: "Better words.jpg",
    });
  });

  it("asks which one to drop when there are enough", async () => {
    mocks.changeable.mockResolvedValue({
      pictures: Array.from({ length: MAX_OWNER_BRAND_PICTURES }, (_, i) => ({
        fileId: `p-${i}`,
        description: "x",
        fromOwner: true,
      })),
      logo: null,
    });
    await expect(
      saveCmoBrandPicture(cuso, { fileId: "sent-1", description: "A desk" }),
    ).rejects.toThrow("Ask which one");
  });
});

describe("removeCmoBrandPicture", () => {
  it("refuses anything but a brand picture", async () => {
    mocks.pictureFileIds.mockResolvedValue([]);
    await expect(removeCmoBrandPicture(cuso, "page-shot")).rejects.toThrow(
      "not one of the brand pictures",
    );
    expect(mocks.unlink).not.toHaveBeenCalled();
  });

  it("counts only the chosen picture as taken out, not an older one of its slot", async () => {
    mocks.pictureFileIds.mockResolvedValue(["blue", "red-earlier"]);
    await removeCmoBrandPicture(cuso, "blue");
    expect(mocks.unlink.mock.calls.map(([, id]) => id)).toEqual(["blue"]);
    expect(db.fileProjectLink.deleteMany).toHaveBeenCalledWith({
      where: { projectId: "project-1", resourceId: { in: ["red-earlier"] } },
    });
  });

  it("says when a file could not be taken out", async () => {
    mocks.pictureFileIds.mockResolvedValue(["old-1"]);
    mocks.unlink.mockResolvedValue(false);
    await expect(removeCmoBrandPicture(cuso, "old-1")).rejects.toThrow(
      "could not be taken out",
    );
  });
});

describe("the owner's logo", () => {
  it("saves a dark logo as the main one, drops the one before and keeps the white one", async () => {
    mocks.logoFileIds.mockImplementation(async (_project, prefix) =>
      prefix === "owner-logo-main-" ? ["saved-1", "logo-before"] : ["white"],
    );
    const result = await setCmoOwnerLogo(cuso, "sent-1");
    expect(mocks.save.mock.calls[0]?.[1]).toMatchObject({
      folder: "Brand research/Logo",
      filename: expect.stringMatching(/^owner-logo-main-[0-9a-f]{16}\.png$/),
    });
    expect(mocks.unlink.mock.calls.map(([, id]) => id)).toEqual([
      "logo-before",
    ]);
    expect(result).toMatchObject({
      lightOnly: false,
      solidBackground: false,
      otherKept: true,
    });
  });

  it("keeps the logo before when the new one is not on the Project", async () => {
    mocks.logoFileIds.mockResolvedValue(["logo-before"]);
    linkOfSavedFileFails();
    await expect(setCmoOwnerLogo(cuso, "sent-1")).rejects.toThrow(
      "could not be saved",
    );
    expect(mocks.unlink).not.toHaveBeenCalled();
  });

  it("keeps a white logo for dark backgrounds and names a solid background", async () => {
    mocks.read.mockResolvedValue(await mark("#ffffff", CLEAR));
    expect((await setCmoOwnerLogo(cuso, "sent-1")).lightOnly).toBe(true);
    expect(mocks.save.mock.calls[0]?.[1].filename).toMatch(/^owner-logo-dark-/);

    mocks.read.mockResolvedValue(
      await mark("#112233", { r: 255, g: 255, b: 255, alpha: 1 }),
    );
    expect((await setCmoOwnerLogo(cuso, "sent-2")).solidBackground).toBe(true);
  });

  it("goes back to the site's logo", async () => {
    expect(await clearCmoOwnerLogo(cuso)).toBe(false);
    mocks.logoFileIds.mockResolvedValue(["logo-1"]);
    expect(await clearCmoOwnerLogo(cuso)).toBe(true);
    expect(mocks.unlink).toHaveBeenCalledTimes(1);
  });
});
