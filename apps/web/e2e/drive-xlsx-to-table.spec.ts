import { expect } from "@playwright/test";
import JSZip from "jszip";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user turns one sheet of an Excel workbook in Files into a Table:
// upload an invented two-sheet workbook, open it, Open as table, pick the
// second sheet, check its mapping, create, and find its rows in the Table.
const SHEETS: Record<string, (string | number)[][]> = {
  Shops: [
    ["Shop", "Zip", "Orders"],
    ["Corner Bakery", "01067", 12],
    ["Harbour Deli", "04109", 7],
  ],
  Deliveries: [
    ["Shop", "Boxes", "Driver"],
    ["Corner Bakery", 4, "Mina"],
    ["Harbour Deli", 2, "Oskar"],
  ],
};

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** An Excel workbook: text as inline strings, numbers as numbers. */
async function workbook(): Promise<Buffer> {
  const zip = new JSZip();
  const names = Object.keys(SHEETS);
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join("")}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${names
      .map(
        (name, i) =>
          `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
      )
      .join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join("")}</Relationships>`,
  );
  names.forEach((name, i) => {
    const rows = SHEETS[name]
      .map(
        (row) =>
          `<row>${row
            .map((value) =>
              typeof value === "number"
                ? `<c><v>${value}</v></c>`
                : `<c t="inlineStr"><is><t>${value}</t></is></c>`,
            )
            .join("")}</row>`,
      )
      .join("");
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>`,
    );
  });
  return zip.generateAsync({ type: "nodebuffer" });
}

test.use(touchBelowDesktop);

test("a new user opens one sheet of an Excel file from Files as a table", async ({
  signedInPage: page,
}) => {
  test.fail(
    true,
    "apps/web/src/app/(app)/drive/tables/table-create-dialog.tsx:555 calls t('sheet') while apps/web/messages/en.json:13648 defines 'sheet' as a nested object, throwing next-intl INSUFFICIENT_PATH in console errors.",
  );
  const errors = collectPageErrors(page);

  await page.goto("/drive?view=workspace");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("tab", { name: "Workspace", selected: true }),
  ).toBeVisible();

  await page
    .locator('input[type="file"]:not([webkitdirectory])')
    .first()
    .setInputFiles({
      name: "Spring plan.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: await workbook(),
    });
  await page.getByRole("link", { name: "Spring plan.xlsx" }).click();
  const viewer = page.getByTestId("drive-file-viewer");
  await expect(viewer.getByText("Harbour Deli").first()).toBeVisible();

  await viewer.getByRole("button", { name: "Open as table" }).click();
  const create = page.getByRole("dialog", { name: "New table" });
  const sheet = create.getByLabel("Sheet");
  await expect(sheet).toBeVisible();
  await expect(create.getByLabel("Title")).toHaveValue("Spring plan");
  await sheet.selectOption({ label: "Deliveries" });
  await expect(create.getByText(/Oskar/)).toBeVisible();
  const columnNames = create.getByRole("textbox", { name: "Column name" });
  await expect(columnNames.nth(0)).toHaveValue("Shop");
  await expect(columnNames.nth(1)).toHaveValue("Boxes");
  await expect(columnNames.nth(2)).toHaveValue("Driver");

  await create.getByRole("button", { name: "Create table" }).click();
  await expect(page).toHaveURL(/\/tables\//);
  const grid = page.getByRole("grid");
  await expect(grid.getByText("Oskar")).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
