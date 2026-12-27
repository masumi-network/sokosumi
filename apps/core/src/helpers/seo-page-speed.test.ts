import { describe, expect, it } from "vitest";
import { legacyReport, SEO_TEST_PAGE } from "@/test-fixtures/project-seo";
import {
  parsePublicSeoArtifact,
  publicSeoPayloadSchema,
} from "./project-seo-report";
import { readPageSpeed, scopedPageSpeed } from "./seo-page-speed";

const median = { lcp: 7400, fcp: 1200, cls: 0, si: 3600, tbt: 180 };
const insight = {
  id: "unused-javascript",
  title: "Reduce unused JavaScript",
  detail: "Potential savings of 108 KiB.",
  action: "Defer scripts until they are needed.",
};
const sourceRecord = "c".repeat(64);
const readings = (url: string) => ({
  mobile: {
    lab: {
      runs: 1,
      ok: 1,
      median,
      lighthouse: "13.6.0",
      sourceRefs: [
        {
          record: sourceRecord,
          port: "psi",
          request: { port: "psi", url, device: "mobile" },
          outcome: { kind: "ok", status: 200 },
        },
      ],
      pageSpeed: {
        sourceRecord,
        scores: { performance: 72 },
        insights: [
          insight,
          { ...insight, id: "foreign", detail: "contact private@example.com" },
        ],
      },
    },
    field: { none: "no CrUX data for the URL, origin: no data" },
  },
  desktop: {
    lab: { none: "Time budget expired" },
    field: {
      none: "URL: Not checked: public worker excluded CrUX",
      failed: true,
    },
  },
});

describe("imported full-audit PageSpeed evidence", () => {
  it("round-trips only source-bound, anonymous request timings with the measured insights", () => {
    const speed = readings(SEO_TEST_PAGE);
    const waterfall = {
      requests: [
        {
          startMs: 1.25,
          endMs: 22.5,
          resourceType: "Script",
          transferBytes: 1024,
        },
        { startMs: 20, endMs: 42, resourceType: "Other" },
      ],
      omitted: 2,
    };
    const read = (data: unknown, record = sourceRecord) => {
      const lab = speed.mobile.lab;
      const imported = parsePublicSeoArtifact({
        ...legacyReport(),
        speed: {
          ...speed,
          mobile: {
            ...speed.mobile,
            lab: {
              ...lab,
              pageSpeed: {
                ...lab.pageSpeed,
                sourceRecord: record,
                waterfall: data,
              },
            },
          },
        },
      });
      return publicSeoPayloadSchema.parse(JSON.parse(JSON.stringify(imported)))
        .pageSpeed?.[0]?.lab;
    };
    expect(read(waterfall)).toMatchObject({
      status: "measured",
      pageSpeed: { waterfall, insights: [insight] },
    });
    expect(read(waterfall, "0".repeat(64))).not.toHaveProperty("pageSpeed");
    for (const requests of [
      [{ ...waterfall.requests[0], url: "https://private.test/resource" }],
      [{ ...waterfall.requests[0], endMs: 0 }],
      [{ ...waterfall.requests[0], resourceType: "sensitive description" }],
      Array(101).fill(waterfall.requests[0]),
    ]) {
      const lab = read({ requests, omitted: 0 });
      expect(lab).not.toHaveProperty("pageSpeed.waterfall");
      expect(lab).toMatchObject({
        status: "measured",
        pageSpeed: { insights: [insight] },
      });
    }
  });
  it("saves both devices for each audited page and keeps lab diagnostics separate from absent field data", () => {
    const first = legacyReport(),
      other = "https://example.test/second";
    const result = parsePublicSeoArtifact({
      kind: "site",
      rulebookVersion: "v",
      pages: [
        { ...first, speed: readings(SEO_TEST_PAGE) },
        { ...first, request: { url: other }, speed: readings(other) },
      ],
    });
    const stored = publicSeoPayloadSchema.parse(
      JSON.parse(JSON.stringify(result)),
    );
    expect(stored.pageSpeed).toHaveLength(4);
    const selected = scopedPageSpeed(stored.pageSpeed, new Set([other]));
    expect(selected).toHaveLength(2);
    expect(selected?.[0]).toMatchObject({
      pageUrl: other,
      device: "mobile",
      field: { status: "no_data" },
      lab: {
        status: "measured",
        median,
        pageSpeed: { scores: { performance: 72 }, insights: [insight] },
      },
    });
    expect(selected?.[1]).toMatchObject({
      device: "desktop",
      lab: { status: "deadline" },
      field: { status: "not_checked" },
    });
  });
  it("labels an operator budget, a Google quota and skipped field reads independently", () => {
    const raw = legacyReport();
    const field = {
      none: "Chrome UX Report field data was not collected by this public audit.",
      failed: true,
    };
    const rows = parsePublicSeoArtifact({
      ...raw,
      speed: {
        mobile: {
          field,
          lab: { none: "The audit reached its PageSpeed request budget." },
        },
        desktop: {
          field,
          lab: {
            none: "Google declined the PageSpeed request because its quota was exhausted.",
          },
        },
      },
    }).pageSpeed;
    expect(rows?.map((row) => [row.lab.status, row.field.status])).toEqual([
      ["budget", "not_checked"],
      ["quota", "not_checked"],
    ]);
  });
  it("reads the worker's words for a read it did not send and for a record without data", () => {
    const raw = legacyReport();
    const ref = (request: object, outcome: object) => ({
      port: "crux",
      request: { port: "crux", url: SEO_TEST_PAGE, ...request },
      outcome,
    });
    // A reduced check reads the record of all devices first. That request names no device.
    const all = { params: { kind: "record", level: "url", formFactor: "all" } };
    const own = { device: "mobile", params: { kind: "record", level: "url" } };
    const status = (field: object, lab: object = { none: "not read" }) => {
      const row = parsePublicSeoArtifact({
        ...raw,
        speed: { mobile: { field, lab } },
      }).pageSpeed?.[0];
      return [row?.field.status, row?.lab.status];
    };
    expect(
      status(
        {
          none: "no CrUX data for this URL",
          sourceRefs: [ref(all, { kind: "no-data", status: 404 })],
        },
        { none: "one lab page per template: /* is measured on p1" },
      ),
    ).toEqual(["no_data", "not_checked"]);
    expect(
      status({
        none: "the CrUX record for this URL holds no measured value",
        sourceRefs: [ref(own, { kind: "ok", status: 200 })],
      }),
    ).toEqual(["no_data", "not_checked"]);
    expect(status({ none: "not read", failed: true })).toEqual([
      "not_checked",
      "not_checked",
    ]);
    // A read with a failed source was sent: it is no skipped read.
    expect(
      status({
        none: "not read",
        failed: true,
        sourceRefs: [ref(own, { kind: "error", message: "x" })],
      })[0],
    ).toBe("unavailable");
    // The History of all devices does not say that the current record holds no data.
    expect(
      status({
        none: "no CrUX data for this URL",
        sourceRefs: [
          ref(
            { params: { kind: "history", level: "url", formFactor: "all" } },
            { kind: "no-data", status: 404 },
          ),
        ],
      })[0],
    ).toBe("unavailable");
    // The worker's CrUX gaps start with "was not collected": the suffix is the cause.
    const notCollected =
      "URL: Chrome UX Report field data was not collected by this public audit.";
    const sent = [ref(all, { kind: "error", message: "x" })];
    expect(
      [
        "Google did not accept the CrUX request.",
        "CrUX did not return a usable response.",
        "The speed time limit had passed.",
        "The worker holds no PageSpeed key.",
      ].map(
        (cause) =>
          status({
            none: `${notCollected} ${cause}`,
            failed: true,
            sourceRefs: sent,
          })[0],
      ),
    ).toEqual(["unavailable", "unavailable", "deadline", "not_checked"]);
    // The lab template sentence is no field reason.
    expect(
      status({ none: "one lab page per template: /* is measured on p1" })[0],
    ).toBe("unavailable");
    // A lab read with a failed source was sent too.
    expect(
      status(
        { none: "not read" },
        {
          none: "not read",
          sourceRefs: [
            {
              port: "psi",
              request: {
                port: "psi",
                url: SEO_TEST_PAGE,
                device: "mobile",
                params: { run: 1 },
              },
              outcome: { kind: "error", message: "x" },
            },
          ],
        },
      )[1],
    ).toBe("unavailable");
    // An outcome kind that is no string is no failed source, and it does not stop the read of the page.
    expect(
      status(
        { none: "not read" },
        {
          none: "not read",
          sourceRefs: [
            {
              port: "psi",
              request: {
                port: "psi",
                url: SEO_TEST_PAGE,
                device: "mobile",
                params: { run: 1 },
              },
              outcome: JSON.parse('{"kind":{"toString":1}}'),
            },
          ],
        },
      )[1],
    ).toBe("not_checked");
    // A device History without data does not say that the current record holds no data.
    expect(
      status({
        none: "no CrUX data for this URL",
        sourceRefs: [
          ref(
            { device: "mobile", params: { kind: "history", level: "url" } },
            { kind: "no-data", status: 404 },
          ),
        ],
      })[0],
    ).toBe("unavailable");
    // A template or a page with a failure word in its name is no failure.
    for (const none of [
      "one lab page per template: /quota/* is measured on p1",
      "one lab page per template: /docs/* is measured on https://example.com/timeout",
    ])
      expect(status({ none: "not read" }, { none })[1]).toBe("not_checked");
    // Words that only hold "not read" are no skipped read.
    expect(status({ none: "not read" }, { none: "could not read" })[1]).toBe(
      "unavailable",
    );
    // The record of all devices is no source of a device's measured value.
    expect(
      status({
        level: "url",
        url: SEO_TEST_PAGE,
        period: null,
        p75: { lcp: 1300, inp: 60, cls: 0, ttfb: null, fcp: null },
        sourceRefs: [ref(all, { kind: "ok", status: 200 })],
      })[0],
    ).toBe("unavailable");
    // A record of another device still tells nothing of this device.
    expect(
      status({
        none: "no CrUX data for this URL",
        sourceRefs: [
          ref({ ...own, device: "desktop" }, { kind: "no-data", status: 404 }),
        ],
      })[0],
    ).toBe("unavailable");
  });
  it("does not assign a different page or device's lab sample to the audited page", () => {
    const raw = legacyReport();
    const speed = readings("https://other.test/");
    const result = parsePublicSeoArtifact({ ...raw, speed });
    expect(result.pageSpeed?.[0]?.lab).toEqual({ status: "unavailable" });
    expect(
      parsePublicSeoArtifact({
        ...raw,
        header: { ...raw.header, finalUrl: { mobile: "https://other.test/" } },
        speed,
      }).pageSpeed?.map((row) => row.device),
    ).toEqual(["desktop"]);
    expect(parsePublicSeoArtifact(raw).pageSpeed).toEqual([]);
  });
  it("only shows Lighthouse diagnostics from a successful referenced sample and binds field data to its device", () => {
    const raw = legacyReport();
    const speed = readings(SEO_TEST_PAGE);
    const lab = speed.mobile.lab;
    for (const invalid of [
      { ...lab, pageSpeed: { ...lab.pageSpeed, sourceRecord: "0".repeat(64) } },
      {
        ...lab,
        sourceRefs: [
          {
            ...lab.sourceRefs[0],
            outcome: { kind: "error", message: "timeout" },
          },
        ],
      },
      { ...lab, sourceRefs: undefined },
    ]) {
      const result = parsePublicSeoArtifact({
        ...raw,
        speed: {
          mobile: {
            lab: invalid,
            field: {
              level: "url",
              url: SEO_TEST_PAGE,
              period: null,
              p75: { lcp: 1000, inp: 90, cls: 0.1, ttfb: null, fcp: null },
              sourceRefs: [
                {
                  port: "crux",
                  request: {
                    port: "crux",
                    url: SEO_TEST_PAGE,
                    device: "desktop",
                  },
                },
              ],
            },
          },
        },
      }).pageSpeed?.[0];
      expect(result?.lab).not.toHaveProperty("pageSpeed.scores");
      expect(result?.field).toEqual({ status: "unavailable" });
    }
  });
  it("does not turn an unsuccessful CrUX origin read into confirmed absence of data", () => {
    const raw = legacyReport();
    const field = {
      none: "no CrUX data for the URL, origin: server unavailable",
      sourceRefs: [
        {
          port: "crux",
          request: { port: "crux", url: SEO_TEST_PAGE, device: "mobile" },
          outcome: { kind: "error", message: "server unavailable" },
        },
      ],
    };
    expect(
      parsePublicSeoArtifact({ ...raw, speed: { mobile: { field } } })
        .pageSpeed?.[0]?.field,
    ).toEqual({ status: "unavailable" });
  });
  it("requires a successful record at the claimed CrUX level when sources exist", () => {
    const raw = legacyReport();
    const page = new URL(SEO_TEST_PAGE);
    const field = {
      level: "url",
      url: SEO_TEST_PAGE,
      period: null,
      p75: { lcp: 1300, inp: 60, cls: 0, ttfb: null, fcp: null },
    };
    const ref = {
      port: "crux",
      request: {
        port: "crux",
        device: "mobile",
        url: SEO_TEST_PAGE,
        params: { kind: "record", level: "url" },
      },
      outcome: { kind: "ok", status: 200 },
    };
    const fieldWith = (source: unknown, result = field) =>
      parsePublicSeoArtifact({
        ...raw,
        speed: { mobile: { field: { ...result, sourceRefs: [source] } } },
      }).pageSpeed?.[0]?.field;
    expect(fieldWith(ref)?.status).toBe("measured");
    expect(
      fieldWith({ ...ref, outcome: { kind: "error", message: "failed" } })
        ?.status,
    ).toBe("unavailable");
    expect(
      fieldWith({
        ...ref,
        request: { ...ref.request, params: { kind: "history", level: "url" } },
      })?.status,
    ).toBe("unavailable");
    expect(
      fieldWith({
        ...ref,
        request: {
          ...ref.request,
          url: page.origin,
          params: { kind: "record", level: "origin" },
        },
      })?.status,
    ).toBe("unavailable");
    const foreign = {
      ...field,
      url: new URL("/other-page", page.origin).href,
      identity: { pageAssessment: "not_determined" },
    };
    expect(fieldWith(ref, foreign)?.status).toBe("unavailable");
    const lab = readings(SEO_TEST_PAGE).mobile.lab;
    expect(
      parsePublicSeoArtifact({
        ...raw,
        speed: {
          mobile: {
            lab: {
              ...lab,
              sourceRefs: [
                {
                  ...lab.sourceRefs[0],
                  outcome: { kind: "error", message: "failed" },
                },
              ],
            },
          },
        },
      }).pageSpeed?.[0]?.lab,
    ).toEqual({ status: "unavailable" });
  });
  it("retains legacy origin field context and does not fabricate a Google score for older lab runs", () => {
    const raw = legacyReport();
    const origin = new URL(SEO_TEST_PAGE).origin;
    const p75 = { lcp: 2000, inp: 111, cls: 0.1, ttfb: null, fcp: 1200 };
    const lab = { runs: 3, ok: 3, median, lighthouse: "13.5.0" };
    const result = parsePublicSeoArtifact({
      ...raw,
      speed: {
        mobile: {
          field: { level: "origin", url: origin, p75, period: null },
          lab,
        },
      },
    });
    expect(result.pageSpeed?.[0]).toEqual({
      pageUrl: SEO_TEST_PAGE,
      testedUrl: SEO_TEST_PAGE,
      device: "mobile",
      field: {
        status: "measured",
        level: "origin",
        // The stored form has the root slash.
        url: origin + "/",
        p75,
        period: null,
      },
      lab: { status: "measured", ...lab },
    });
  });

  it("reads a Lighthouse version that is not plain as null and keeps the measurement, fresh and stored", () => {
    const leak = "13.6.0-sk-live-abcdef123456";
    const versions = [
      ["13.6.0", "13.6.0"],
      ["12.0.0-beta.1", "12.0.0-beta.1"],
      [leak, null],
      ["1.0-AKIAIOSFODNN7EXAMPLE", null],
      ["v13.6.0", null],
      [`13.${"1".repeat(40)}`, null],
    ] as const;
    for (const [version, expected] of versions) {
      const speed = readings(SEO_TEST_PAGE);
      const fresh = readPageSpeed(
        {
          mobile: {
            ...speed.mobile,
            lab: { ...speed.mobile.lab, lighthouse: version },
          },
        },
        SEO_TEST_PAGE,
      );
      expect(fresh[0]?.lab).toMatchObject({
        status: "measured",
        median,
        lighthouse: expected,
      });
      const result = parsePublicSeoArtifact({ ...legacyReport(), speed });
      const stored = JSON.parse(JSON.stringify(result));
      stored.pageSpeed[0].lab.lighthouse = version;
      expect(
        publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.lab,
      ).toMatchObject({
        status: "measured",
        median,
        lighthouse: expected,
      });
    }
  });

  it("drops a stored measurement the row schema refuses and keeps the others and the audit", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: readings(SEO_TEST_PAGE),
        }),
      ),
    );
    const [valid] = stored.pageSpeed;
    stored.pageSpeed = [valid, { ...valid, device: "watch" }];
    const read = publicSeoPayloadSchema.safeParse(stored);
    expect(read.success).toBe(true);
    expect(read.data?.pageSpeed).toEqual([valid]);
    // A lab with a status Core does not know costs the lab only, as on a fresh import (review pass 16).
    stored.pageSpeed = [{ ...valid, lab: { status: "broken" } }];
    expect(publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.lab).toEqual({
      status: "unavailable",
    });
    // A measured lab Core cannot read costs the lab only: the field data stays.
    stored.pageSpeed = [{ ...valid, lab: { ...valid.lab, runs: 0, ok: 0 } }];
    const kept = publicSeoPayloadSchema.parse(stored).pageSpeed?.[0];
    expect([kept?.lab, kept?.field]).toEqual([
      { status: "unavailable" },
      valid.field,
    ]);
  });

  it("reads a measured lab without a Lighthouse version as version null, fresh and stored", () => {
    const speed = readings(SEO_TEST_PAGE);
    const { lighthouse: _, ...lab } = speed.mobile.lab as Record<
      string,
      unknown
    >;
    const fresh = readPageSpeed(
      { mobile: { ...speed.mobile, lab } },
      SEO_TEST_PAGE,
    );
    expect(fresh[0]?.lab).toMatchObject({
      status: "measured",
      lighthouse: null,
    });
    const stored = JSON.parse(
      JSON.stringify(parsePublicSeoArtifact({ ...legacyReport(), speed })),
    );
    delete stored.pageSpeed[0].lab.lighthouse;
    expect(
      publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.lab,
    ).toMatchObject({
      status: "measured",
      lighthouse: null,
    });
  });

  it("drops a stored insight the schema refuses and keeps its device and the other insights", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: readings(SEO_TEST_PAGE),
        }),
      ),
    );
    const row = stored.pageSpeed.find(
      (item: { lab: { pageSpeed?: { insights: unknown[] } } }) =>
        item.lab.pageSpeed?.insights.length,
    );
    const [valid] = row.lab.pageSpeed.insights;
    row.lab.pageSpeed.insights = [
      valid,
      { ...valid, title: "" },
      { ...valid, id: "Unknown" },
      { ...valid, detail: "a".repeat(601) },
    ];
    const read = publicSeoPayloadSchema.parse(stored);
    expect(read.pageSpeed).toHaveLength(stored.pageSpeed.length);
    expect(
      read.pageSpeed?.find((item) => item.device === row.device)?.lab,
    ).toMatchObject({ pageSpeed: { insights: [valid] } });
  });

  it("reads the first 20 stored insights and keeps the device of a longer list", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: readings(SEO_TEST_PAGE),
        }),
      ),
    );
    const row = stored.pageSpeed.find(
      (item: { lab: { pageSpeed?: { insights: unknown[] } } }) =>
        item.lab.pageSpeed?.insights.length,
    );
    const [valid] = row.lab.pageSpeed.insights;
    row.lab.pageSpeed.insights = Array.from({ length: 21 }, () => valid);
    const read = publicSeoPayloadSchema.parse(stored);
    expect(read.pageSpeed).toHaveLength(stored.pageSpeed.length);
    expect(
      read.pageSpeed?.find((item) => item.device === row.device)?.lab,
    ).toMatchObject({ pageSpeed: { insights: { length: 20 } } });
    // A part of the details Core cannot read goes, as on a fresh import: the device stays.
    const labOf = (details: unknown) => {
      row.lab.pageSpeed = details;
      const kept = publicSeoPayloadSchema
        .parse(stored)
        .pageSpeed?.find((item) => item.device === row.device)?.lab;
      return kept?.status === "measured" ? (kept.pageSpeed ?? "none") : kept;
    };
    const { scores } = row.lab.pageSpeed;
    expect(labOf(null)).toBe("none");
    expect(labOf({ scores, insights: null })).toEqual({ scores, insights: [] });
    expect(labOf({ scores: { performance: 150 }, insights: [valid] })).toEqual({
      scores: {},
      insights: [valid],
    });
    expect(
      labOf({ scores, insights: [valid], measuredAt: "not-a-date" }),
    ).toEqual({ scores, insights: [valid] });
  });

  it("reads a stored collection that is no array as absent and keeps two measurements per audit slot", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: readings(SEO_TEST_PAGE),
        }),
      ),
    );
    const [valid] = stored.pageSpeed;
    const none = publicSeoPayloadSchema.safeParse({
      ...stored,
      pageSpeed: null,
    });
    expect([none.success, none.data?.pageSpeed]).toEqual([true, undefined]);
    const many = publicSeoPayloadSchema.safeParse({
      ...stored,
      pageSpeed: Array.from({ length: 41 }, () => valid),
    });
    expect([many.success, many.data?.pageSpeed?.length]).toEqual([true, 40]);
  });

  it("stores the checked form of a field URL and reads a stored spelling with another host case", () => {
    const books = "https://example.test/books";
    const spelled = "https://EXAMPLE.test/books";
    const p75 = { lcp: 2000, inp: 111, cls: 0.1, ttfb: null, fcp: 1200 };
    const speed = {
      ...readings(books),
      mobile: {
        ...readings(books).mobile,
        field: { level: "url", url: spelled, p75, period: null },
      },
    };
    const result = parsePublicSeoArtifact({
      ...legacyReport(),
      request: { url: books },
      speed,
    });
    const measured = { status: "measured", url: books, p75 };
    expect(readPageSpeed(speed, books)[0]?.field).toMatchObject(measured);
    expect(result.pageSpeed?.[0]).toMatchObject({
      field: measured,
      lab: { status: "measured" },
    });
    const stored = JSON.parse(JSON.stringify(result));
    expect(publicSeoPayloadSchema.parse(stored).pageSpeed).toEqual(
      result.pageSpeed,
    );
    // An audit Core stored with the worker's spelling keeps its field and its lab result.
    stored.pageSpeed[0].field.url = spelled;
    expect(publicSeoPayloadSchema.parse(stored).pageSpeed).toEqual(
      result.pageSpeed,
    );
    // A spelling Core does not read (a path with dots, the default port) is no field data. The lab result
    // stays, as on a fresh import.
    for (const url of [
      "https://example.test/x/../books",
      "https://example.test:443/books",
    ]) {
      stored.pageSpeed[0].field.url = url;
      expect(publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]).toMatchObject(
        {
          device: "mobile",
          field: { status: "unavailable" },
          lab: { status: "measured" },
        },
      );
      expect(
        readPageSpeed(
          {
            ...speed,
            mobile: { ...speed.mobile, field: { ...speed.mobile.field, url } },
          },
          books,
        )[0],
      ).toMatchObject({
        field: { status: "unavailable" },
        lab: { status: "measured" },
      });
    }
    // A measured field without a URL is no field data either: the lab result stays.
    for (const url of [null, undefined]) {
      stored.pageSpeed[0].field.url = url;
      expect(
        publicSeoPayloadSchema.parse(JSON.parse(JSON.stringify(stored)))
          .pageSpeed?.[0],
      ).toMatchObject({
        device: "mobile",
        field: { status: "unavailable" },
        lab: { status: "measured" },
      });
    }
    // So is a measured field with another part Core cannot read.
    for (const part of [{ level: "bogus" }, { period: "x" }, { p75: null }]) {
      const copy = JSON.parse(JSON.stringify(stored));
      copy.pageSpeed[0].field = {
        ...copy.pageSpeed[0].field,
        url: books,
        ...part,
      };
      expect(publicSeoPayloadSchema.parse(copy).pageSpeed?.[0]).toMatchObject({
        device: "mobile",
        field: { status: "unavailable" },
        lab: { status: "measured" },
      });
    }
  });
});

describe("CrUX History on a measured field", () => {
  const historyRecord = "d".repeat(64);
  const ref = (kind: string, level = "url", record = "e".repeat(64)) => ({
    record,
    port: "crux",
    request: {
      port: "crux",
      device: "mobile",
      url: SEO_TEST_PAGE,
      params: { kind, level },
    },
    outcome: { kind: "ok", status: 200 },
  });
  const weeks = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      new Date(Date.UTC(2026, 0, 4 + 7 * i)).toISOString().slice(0, 10),
    );
  const points = (days: string[]) =>
    days.map((last, i) => ({ last, p75: i === 1 ? null : 1000 + i }));
  const three = weeks(3);
  const series = {
    lcp: points(three),
    inp: points(three),
    cls: points(three),
    fcp: points(three),
    ttfb: points(three),
  };
  const historyOf = (history: object, sourceRefs: unknown[] | undefined) => {
    const field = parsePublicSeoArtifact({
      ...legacyReport(),
      speed: {
        mobile: {
          field: {
            level: "url",
            url: SEO_TEST_PAGE,
            period: null,
            p75: { lcp: 1300, inp: 60, cls: 0, ttfb: null, fcp: null },
            history: { sourceRecord: historyRecord, reason: null, ...history },
            ...(sourceRefs && { sourceRefs }),
          },
        },
      },
    }).pageSpeed?.[0]?.field;
    return field && "history" in field ? field.history : "no field history";
  };
  const bound = [ref("record"), ref("history", "url", historyRecord)];

  it("keeps the weekly series of the three Core Web Vitals for a comparable, bound history", () => {
    expect(historyOf({ status: "comparable", series }, bound)).toEqual({
      status: "comparable",
      weeks: three,
      lcp: [1000, null, 1002],
      inp: [1000, null, 1002],
      cls: [1000, null, 1002],
    });
  });

  it("shows no series for a population that is not comparable", () => {
    for (const status of ["incompatible_population", "legacy_unverified"])
      expect(historyOf({ status, series }, bound)).toEqual({ status });
  });

  it("shows no series when the history record is not a successful history read at the field's level", () => {
    const refused = { status: "unavailable" };
    for (const refs of [
      [ref("record"), ref("history", "url", "f".repeat(64))],
      [ref("record", "url", historyRecord)],
      [
        ref("record"),
        {
          ...ref("history", "url", historyRecord),
          outcome: { kind: "no-data" },
        },
      ],
    ])
      expect(historyOf({ status: "comparable", series }, refs)).toEqual(
        refused,
      );
    // An origin history read is no history of the URL's own field data. Its request names the origin.
    const origin = ref("history", "origin", historyRecord);
    origin.request.url = new URL(SEO_TEST_PAGE).origin;
    expect(
      historyOf({ status: "comparable", series }, [ref("record"), origin]),
    ).toEqual(refused);
    // A Report from before source references cannot prove the series.
    expect(historyOf({ status: "comparable", series }, undefined)).toEqual({
      status: "legacy_unverified",
    });
  });

  it("keeps the newest 40 weeks and leaves out a metric with unordered, invalid or other weeks", () => {
    const long = weeks(45);
    const read = historyOf(
      {
        status: "comparable",
        series: {
          lcp: points(long),
          inp: points([...long].reverse()),
          cls: points(long.slice(0, 44)),
        },
      },
      bound,
    );
    expect(read).toMatchObject({ status: "comparable", weeks: long.slice(5) });
    expect(read).not.toHaveProperty("inp");
    expect(read).not.toHaveProperty("cls");
    expect(
      historyOf(
        {
          status: "comparable",
          series: {
            lcp: [{ last: "2026-13-45", p75: 1 }],
            inp: [{ last: "2026-01-04", p75: -1 }],
            cls: "x",
          },
        },
        bound,
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("keeps the status of a bound, comparable history that has no series", () => {
    expect(historyOf({ status: "comparable" }, bound)).toEqual({
      status: "comparable",
    });
    expect(historyOf({ status: "comparable" }, [ref("record")])).toEqual({
      status: "unavailable",
    });
  });

  it("refuses a week that is no calendar date", () => {
    expect(
      historyOf(
        {
          status: "comparable",
          series: { lcp: [{ last: "2026-02-31", p75: 1300 }] },
        },
        bound,
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("reads a series that is no object as an unavailable history", () => {
    for (const broken of ["broken", 42, [], false])
      expect(
        historyOf({ status: "comparable", series: broken }, bound),
      ).toEqual({ status: "unavailable" });
    expect(historyOf({ status: "comparable", series: null }, bound)).toEqual({
      status: "comparable",
    });
  });

  it("reads a series that is no object as unavailable in a Report without source references", () => {
    for (const broken of [false, "broken", []])
      expect(
        historyOf({ status: "comparable", series: broken }, undefined),
      ).toEqual({ status: "unavailable" });
    for (const readable of [{}, { series }, { series: null }])
      expect(
        historyOf({ status: "comparable", ...readable }, undefined),
      ).toEqual({ status: "legacy_unverified" });
  });

  it("reads a stored series that is no object as an unavailable history and keeps the measurement", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: {
            mobile: {
              field: {
                level: "url",
                url: SEO_TEST_PAGE,
                period: null,
                p75: { lcp: 1300, inp: 60, cls: 0, ttfb: null, fcp: null },
                history: {
                  status: "comparable",
                  sourceRecord: historyRecord,
                  series,
                },
                sourceRefs: bound,
              },
            },
          },
        }),
      ),
    );
    for (const broken of [false, "broken", 42, []]) {
      stored.pageSpeed[0].field.history = {
        status: "comparable",
        series: broken,
      };
      expect(
        publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.field,
      ).toMatchObject({
        status: "measured",
        p75: { lcp: 1300 },
        history: { status: "unavailable" },
      });
    }
    // No series is the answer of a read that gave none.
    stored.pageSpeed[0].field.history = { status: "comparable", series: null };
    expect(
      publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.field,
    ).toMatchObject({ history: { status: "comparable" } });
    // Weeks that are not oldest first would turn the trend around: no trend (review pass 18: unavailable, as a
    // fresh import, not a history that goes without a trace).
    for (const weeks of [[...three].reverse(), [three[0], three[0]]]) {
      stored.pageSpeed[0].field.history = { status: "comparable", weeks };
      const field = publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.field;
      expect(field).toMatchObject({
        status: "measured",
        p75: { lcp: 1300 },
        history: { status: "unavailable" },
      });
    }
    stored.pageSpeed[0].field.history = {
      status: "comparable",
      weeks: three,
      lcp: [1, 2, 3],
    };
    expect(
      publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.field,
    ).toMatchObject({ history: { weeks: three } });
    // Only a comparable history holds a series, and a metric has one value per week.
    const historyOfStored = (history: object) => {
      stored.pageSpeed[0].field.history = history;
      const field = publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.field;
      return field && "history" in field ? field.history : "none";
    };
    expect(
      historyOfStored({
        status: "incompatible_population",
        weeks: three,
        lcp: [1, 2, 3],
      }),
    ).toEqual({ status: "incompatible_population" });
    expect(
      historyOfStored({
        status: "comparable",
        weeks: three,
        lcp: [1, 2, 3],
        inp: [1, 2],
      }),
    ).toEqual({ status: "comparable", weeks: three, lcp: [1, 2, 3] });
    // A fresh import stores weeks with each metric: a metric without weeks leaves no trend.
    expect(historyOfStored({ status: "comparable", lcp: [1, 2, 3] })).toEqual({
      status: "unavailable",
    });
    // Each metric is read alone, as on a fresh import: one bad metric does not cost the other ones.
    expect(
      historyOfStored({
        status: "comparable",
        weeks: three,
        lcp: [1, 2, 3],
        inp: [1, -1, 3],
      }),
    ).toEqual({ status: "comparable", weeks: three, lcp: [1, 2, 3] });
    // Metrics that all go leave no trend, as on a fresh import: weeks alone do not say "comparable".
    expect(
      historyOfStored({ status: "comparable", weeks: three, lcp: [1, -1, 3] }),
    ).toEqual({ status: "unavailable" });
    // An empty list is no metric, as on a fresh import, and a fresh import stores weeks only with a metric.
    expect(
      historyOfStored({ status: "comparable", weeks: three, lcp: [] }),
    ).toEqual({ status: "comparable" });
    // A metric that is no list leaves no trend: with empty weeks, without weeks, and next to an empty metric.
    for (const history of [
      { weeks: [], lcp: "bad" },
      { lcp: "bad" },
      { weeks: null, lcp: "bad" },
      { weeks: [], lcp: "bad", inp: [] },
    ])
      expect(historyOfStored({ status: "comparable", ...history })).toEqual({
        status: "unavailable",
      });
    // A status that is not comparable stays, whatever the weeks hold.
    expect(
      historyOfStored({ status: "unavailable", weeks: ["not-a-day"] }),
    ).toEqual({ status: "unavailable" });
    // A fresh import stores no empty series.
    expect(
      historyOfStored({ status: "comparable", weeks: [], lcp: [], inp: [] }),
    ).toEqual({ status: "comparable" });
    // The URLs get the form a fresh import stores: a home page has its root slash.
    const home = JSON.parse(JSON.stringify(stored));
    home.pageUrls = ["https://example.test/"];
    home.pageSpeed[0].pageUrl = home.pageSpeed[0].testedUrl =
      "https://example.test";
    home.pageSpeed[0].field.url = "https://example.test/";
    expect(
      publicSeoPayloadSchema
        .parse(home)
        .pageSpeed?.slice(0, 1)
        .map((row) => [row.pageUrl, row.testedUrl]),
    ).toEqual([["https://example.test/", "https://example.test/"]]);
    // Field data of another host is no data of the tested page; a tested page of another host is no measurement.
    delete stored.pageSpeed[0].field.history;
    stored.pageSpeed[0].field.url = "https://other.test/books";
    expect(publicSeoPayloadSchema.parse(stored).pageSpeed?.[0]?.field).toEqual({
      status: "unavailable",
    });
    stored.pageSpeed[0].field.url = SEO_TEST_PAGE;
    stored.pageSpeed[0].testedUrl = "https://other.test/books";
    expect(
      publicSeoPayloadSchema
        .parse(stored)
        .pageSpeed?.some((row) => row.testedUrl.includes("other.test")),
    ).toBe(false);
  });

  it("reads a stored history whose weeks it cannot read as unavailable, as a fresh import, and keeps the measurement and the audit", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: {
            mobile: {
              field: {
                level: "url",
                url: SEO_TEST_PAGE,
                period: null,
                p75: { lcp: 1300, inp: 60, cls: 0, ttfb: null, fcp: null },
                history: {
                  status: "comparable",
                  sourceRecord: historyRecord,
                  series,
                },
                sourceRefs: bound,
              },
            },
          },
        }),
      ),
    );
    expect(stored.pageSpeed[0].field.history.weeks).toEqual(three);
    // The second value has the form of a day and is no calendar day. Review pass 18: weeks out of order are
    // unavailable too, not dropped without a trace.
    for (const weeks of [
      ["2026-1-4"],
      ["2026-02-31"],
      [three[1], three[0], three[2]],
    ]) {
      stored.pageSpeed[0].field.history.weeks = weeks;
      stored.siteSpeed = {
        rows: [
          {
            url: SEO_TEST_PAGE,
            audited: false,
            devices: [stored.pageSpeed[0]],
          },
        ],
        dropped: 0,
      };
      const read = publicSeoPayloadSchema.safeParse(stored);
      expect(read.success).toBe(true);
      for (const field of [
        read.data?.pageSpeed?.[0]?.field,
        read.data?.siteSpeed?.rows[0]?.devices[0]?.field,
      ]) {
        expect(field).toMatchObject({
          status: "measured",
          p75: { lcp: 1300 },
          history: { status: "unavailable" },
        });
      }
    }
  });
});

describe("the SEO worker's verdicts of a device and a page", () => {
  const deviceVerdict = {
    verdict: "over",
    source: "lab",
    vitals: [
      { metric: "lcp", value: 7400, status: "poor", good: 2500, poor: 4000 },
    ],
    over: ["lcp"],
    worst: "poor",
    trend: {},
  };
  const pageVerdict = {
    verdict: "over",
    over: ["lcp"],
    worst: "poor",
    worstLcp: 7400,
    source: "lab",
    passOn: null,
    trend: null,
  };
  const recommendation = {
    action: "fixLcp",
    priority: "high",
    labLcpMs: 7400,
    insight: { detail: "Render delay is 3 s.", action: "Inline the hero." },
  };
  const withVerdicts = (url: string) => {
    const speed = readings(url);
    return {
      verdict: pageVerdict,
      mobile: { ...speed.mobile, verdict: deviceVerdict, recommendation },
      desktop: { ...speed.desktop, verdict: deviceVerdict },
    };
  };
  const read = (speed: object) =>
    parsePublicSeoArtifact({ ...legacyReport(), speed }).pageSpeed ?? [];

  it("keeps the verdicts when Core read field and lab as the worker did", () => {
    const [mobile, desktop] = read(withVerdicts(SEO_TEST_PAGE));
    expect(mobile).toMatchObject({
      verdict: deviceVerdict,
      recommendation,
      pageVerdict,
    });
    expect(desktop).toMatchObject({ verdict: deviceVerdict, pageVerdict });
    expect(desktop).not.toHaveProperty("recommendation");
  });

  it("drops a device's verdict when Core refused its lab, and the page verdict with it", () => {
    // The lab sample is of another page, so Core reads the lab as unavailable while the worker measured it.
    const speed = withVerdicts(SEO_TEST_PAGE);
    const other = readings("https://other.test/");
    const [mobile, desktop] = read({
      ...speed,
      mobile: { ...speed.mobile, lab: other.mobile.lab },
    });
    expect(mobile?.lab).toEqual({ status: "unavailable" });
    expect(mobile).not.toHaveProperty("verdict");
    expect(mobile).not.toHaveProperty("recommendation");
    expect(desktop).toMatchObject({ verdict: deviceVerdict });
    expect(desktop).not.toHaveProperty("pageVerdict");
  });

  it("drops a device's verdict when Core read a field the worker did not measure", () => {
    const speed = withVerdicts(SEO_TEST_PAGE);
    const [mobile] = read({
      ...speed,
      mobile: { ...speed.mobile, field: { level: "url" } },
    });
    expect(mobile?.field.status).not.toBe("measured");
    expect(mobile).not.toHaveProperty("verdict");
  });

  it("gives no page verdict when one device has no verdict of its own", () => {
    const speed = withVerdicts(SEO_TEST_PAGE);
    const { verdict: _drop, ...desktop } = speed.desktop;
    const rows = read({ ...speed, desktop });
    expect(rows.map((row) => row.pageVerdict)).toEqual([undefined, undefined]);
    expect(rows[0]).toMatchObject({ verdict: deviceVerdict });
  });

  it("shows the recommendation's insight only as public text", () => {
    const speed = withVerdicts(SEO_TEST_PAGE);
    const [mobile] = read({
      ...speed,
      mobile: {
        ...speed.mobile,
        recommendation: {
          ...recommendation,
          insight: { detail: "contact private@example.com", action: "Fix it." },
        },
      },
    });
    expect(mobile?.recommendation).toEqual({
      ...recommendation,
      insight: null,
    });
    // An insight Core cannot read costs the insight only, not the recommendation (review round 1).
    const [empty] = read({
      ...speed,
      mobile: {
        ...speed.mobile,
        recommendation: {
          ...recommendation,
          insight: { detail: "", action: "Fix it." },
        },
      },
    });
    expect(empty?.recommendation).toEqual({ ...recommendation, insight: null });
  });

  it("keeps the verdicts on a stored re-read, and drops them when the stored lab changed", () => {
    const stored = JSON.parse(
      JSON.stringify(
        parsePublicSeoArtifact({
          ...legacyReport(),
          speed: withVerdicts(SEO_TEST_PAGE),
        }),
      ),
    );
    const again = publicSeoPayloadSchema.parse(stored).pageSpeed ?? [];
    expect(again[0]).toMatchObject({
      verdict: deviceVerdict,
      recommendation,
      pageVerdict,
    });
    const [mobile, desktop] = stored.pageSpeed;
    stored.pageSpeed = [
      { ...mobile, lab: { ...mobile.lab, runs: 0, ok: 0 } },
      desktop,
    ];
    const changed = publicSeoPayloadSchema.parse(stored).pageSpeed ?? [];
    expect(changed[0]?.lab).toEqual({ status: "unavailable" });
    expect(changed[0]).not.toHaveProperty("verdict");
    expect(changed[1]).toMatchObject({ verdict: deviceVerdict });
    expect(changed[1]).not.toHaveProperty("pageVerdict");
  });

  it("reads the worker's gap code, and the reason's words in a report from before it", () => {
    const speed = readings(SEO_TEST_PAGE);
    const lab = (none: object) =>
      read({ mobile: { ...speed.mobile, lab: none } })[0]?.lab;
    expect(lab({ none: "Time budget expired", gap: "quota" })).toEqual({
      status: "quota",
    });
    expect(lab({ none: "Time budget expired", gap: "other" })).toEqual({
      status: "deadline",
    });
    expect(lab({ none: "Time budget expired" })).toEqual({
      status: "deadline",
    });
  });
});
