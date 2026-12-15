import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "vitest";
import { feedTypes, sampleResults, videoTypes } from "../public/town/report.js";

const town = new URL("../public/town/", import.meta.url);
const campaigns = JSON.parse(readFileSync(new URL("campaigns.json", town), "utf8"));
const pricing = readFileSync(new URL("../pricing/index.html", town), "utf8");
const sum = (values) => values.reduce((total, n) => total + n, 0);

test("each storefront has a complete selection of posts, graphics and short videos", () => {
  assert.equal(campaigns.length, 5);
  for (const campaign of campaigns) {
    const { id, alt, shorts } = campaign;
    assert.equal(alt.length, 12);
    for (const key of feedTypes) assert.equal(new Set(campaign[key]).size, alt.length);
    assert.equal(shorts.length, 2);
    for (const key of videoTypes) assert(shorts.every((video) => video[key]?.trim()));
    for (const name of [id, id + "-2", id + "-3"]) {
      assert(statSync(new URL(name + ".webp", town)).size > 0);
    }
    for (const kind of ["film", "guide"]) {
      for (const ext of ["jpg", "mp4"]) {
        assert(statSync(new URL(kind + "-" + id + "." + ext, town)).size > 0);
      }
    }
  }
});

test("campaign volumes match pricing and daily figures add up to channel totals", () => {
  const reports = campaigns.map((item, index) => sampleResults(item, index));
  const volumes = Array.from(pricing.matchAll(/(\d+) posts\/mo on 6 networks/g), (m) => Number(m[1]));
  assert.deepEqual(new Set(reports.map((report) => report.posts)), new Set(volumes));
  for (const report of reports) {
    for (const metric of ["views", "engagements"]) {
      const { days, total } = report[metric];
      assert.equal(days.length, 30);
      assert.equal(sum(days), total);
      assert.equal(sum(report.breakdown.map((channel) => channel[metric])), total);
    }
  }
});
