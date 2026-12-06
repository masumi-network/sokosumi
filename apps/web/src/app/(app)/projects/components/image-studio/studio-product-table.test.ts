import { describe, expect, it } from "vitest";

import {
  guessProductColumns,
  newCatalogProducts,
  productsFromTableRows,
} from "./studio-product-table";

describe("guessProductColumns", () => {
  it("matches common spreadsheet headers, exact names first", () => {
    expect(
      guessProductColumns([
        "SKU",
        "Product URL",
        "Name",
        "Details",
        "Price (EUR)",
        "Photo",
      ]),
    ).toEqual({
      name: 2,
      description: 3,
      price: 4,
      url: 1,
      imageUrl: 5,
    });
  });

  it("leaves a field unmapped when no header fits and never reuses a column", () => {
    expect(guessProductColumns(["Title", "Notes"])).toEqual({
      name: 0,
      description: null,
      price: null,
      url: null,
      imageUrl: null,
    });
  });
});

describe("productsFromTableRows", () => {
  const columns = { name: 0, description: 1, price: 2, url: 3, imageUrl: 4 };
  let next = 0;
  const id = () => `id-${++next}`;

  it("turns rows into products, skips rows without a name and drops links that are not public web addresses", () => {
    next = 0;
    const result = productsFromTableRows(
      [
        ["Name", "Description", "Price", "Link", "Image"],
        [
          "  Clay mug ",
          "Glazed",
          19.5,
          "https://shop.example.com/mug",
          "https://shop.example.com/mug.png",
        ],
        ["", "No name", 3, null, null],
        [null, null, null, null, null],
        [
          "Vase",
          ["Blue", "Tall"],
          "€40",
          "not a link",
          "ftp://x.example/v.png",
        ],
      ],
      columns,
      id,
    );
    expect(result).toEqual({
      products: [
        {
          id: "id-1",
          name: "Clay mug",
          description: "Glazed",
          price: "19.5",
          url: "https://shop.example.com/mug",
          imageUrl: "https://shop.example.com/mug.png",
        },
        {
          id: "id-2",
          name: "Vase",
          description: "Blue, Tall",
          price: "€40",
          url: null,
          imageUrl: null,
        },
      ],
      withoutName: 2,
      droppedLinks: 2,
    });
  });

  it("drops links Core would refuse: credentials or longer than 2,048 characters", () => {
    next = 0;
    const long = `https://shop.example.com/${"a".repeat(2_048)}`;
    const { products, droppedLinks } = productsFromTableRows(
      [
        ["Name", "Description", "Price", "Link", "Image"],
        ["Mug", "", "", "https://user:secret@shop.example.com/mug", long],
      ],
      columns,
      id,
    );
    expect(products[0]).toMatchObject({ url: null, imageUrl: null });
    expect(droppedLinks).toBe(2);
  });

  it("cuts text to the catalog limits and leaves unmapped fields empty", () => {
    next = 0;
    const { products } = productsFromTableRows(
      [["Name"], ["x".repeat(200)]],
      { name: 0, description: null, price: null, url: null, imageUrl: null },
      id,
    );
    expect(products).toEqual([
      {
        id: "id-1",
        name: "x".repeat(160),
        description: "",
        price: "",
        url: null,
        imageUrl: null,
      },
    ]);
  });
});

describe("newCatalogProducts", () => {
  const product = (id: string, name: string, url: string | null = null) => ({
    id,
    name,
    description: "",
    price: "",
    url,
    imageUrl: null,
  });

  it("drops duplicates of the catalog and of each other before filling the free slots", () => {
    const existing = [
      product("a", "Mug"),
      product("b", "Vase", "https://x.example/v"),
    ];
    const incoming = [
      product("1", "Mug"),
      product("2", "Vase", "https://x.example/v"),
      product("3", "Bowl"),
      product("4", "Bowl"),
      product("5", "Plate"),
      product("6", "Cup"),
    ];
    expect(
      newCatalogProducts(incoming, existing, 4).map(({ id }) => id),
    ).toEqual(["3", "5"]);
  });

  it("adds nothing when every row duplicates the catalog, even with a free slot", () => {
    expect(
      newCatalogProducts(
        [product("1", "Mug"), product("2", "Mug")],
        [product("a", "Mug")],
        2,
      ),
    ).toEqual([]);
  });
});
