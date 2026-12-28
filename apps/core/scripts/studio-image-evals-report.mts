import { randomInt } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  inspectStudioPixels,
  readStudioWords,
} from "../src/lib/image-studio/studio-pixel-review";
import {
  type Evidence,
  entryPoints,
  hash,
} from "./studio-image-evals-data.mjs";

const esc = (x: unknown) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
function local(dir: string, name: string) {
  if (!name || name !== basename(name) || name === "." || name === "..")
    throw Error("Invalid artifact name");
  return join(dir, name);
}
type Check = { name: string; pass: boolean | null; detail: string };
export function exactText(
  expected: string[],
  actual: string[],
  noText: boolean,
  allowed: string[] = [],
) {
  if (noText) return actual.length === 0;
  return (
    JSON.stringify(actual.filter((line) => !allowed.includes(line))) ===
    JSON.stringify(expected)
  );
}
export async function ocr(path: string): Promise<string[]> {
  const { lines } = await readStudioWords(
    sharp(await readFile(path)).autoOrient(),
  );
  return lines;
}
export async function inspect(r: Evidence, dir: string) {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean | null, detail: string) =>
    checks.push({ name, pass, detail });
  if (r.status !== "completed") {
    add("Delivery", false, r.error ?? r.status);
    if (!r.jobs.length && !r.artifacts.length) return checks;
  }
  const e = r.case.expected;
  add(
    "Entry point",
    r.entryPoint === entryPoints[r.case.surface],
    r.entryPoint,
  );
  add(
    "Image job count",
    r.jobs.length >= e.jobs[0] && r.jobs.length <= e.jobs[1],
    String(r.jobs.length),
  );
  add(
    "Tool routing",
    e.tools.every((t) => r.tools.includes(t)),
    r.tools.join(", "),
  );
  const selected = r.jobs.find((j) => j.id === r.finalJobId);
  if (r.debitIds) {
    const delivered = r.jobs.filter((job) => job.status === "SUCCEEDED");
    add(
      "Exactly one ledger debit per delivered job",
      delivered.length === r.debitIds.length &&
        delivered.every(
          (job) => job.debitId && r.debitIds!.includes(job.debitId),
        ) &&
        new Set(delivered.map((job) => job.debitId)).size === delivered.length,
      `${delivered.length} delivered, ${r.debitIds.length} debits`,
    );
  }
  if (e.placementOnly) {
    const events = r.events as {
      type?: string;
      data?: {
        capability?: { name?: string };
        input?: { placementId?: string; aspectRatio?: string };
      };
    }[];
    const submitted = events.find(
      (event) =>
        event.type === "call.requested" &&
        event.data?.capability?.name === "generate_image",
    )?.data?.input;
    add(
      "Placement-only route",
      submitted?.placementId === e.placementOnly &&
        submitted?.aspectRatio == null &&
        selected?.settings.placementId === e.placementOnly &&
        selected?.settings.aspectRatio === e.aspectRatio,
      JSON.stringify({
        placement: submitted?.placementId,
        explicitRatio: submitted?.aspectRatio,
        resolvedRatio: selected?.settings.aspectRatio,
      }),
    );
  }
  add(
    "Delivered model",
    Boolean(selected && e.models.includes(selected.model)),
    selected?.model ?? "Missing",
  );
  const calls = r.provider as {
    model: string;
    payload: {
      prompt?: string;
      references?: { name: string; sha256?: string }[];
      image_size?: { width?: number; height?: number };
    };
  }[];
  add(
    "Live provider evidence",
    Boolean(selected && calls.some((c) => c.model === selected.endpoint)),
    selected?.endpoint ?? "Missing",
  );
  if (r.case.surface === "studio-chat")
    add(
      "Router observed",
      Boolean((r.router as { model?: string } | undefined)?.model),
      JSON.stringify(r.router),
    );
  if (e.parent)
    add(
      "Selected parent",
      Boolean(r.parentId && selected?.parentId === r.parentId),
      selected?.parentId ?? "Missing",
    );
  const refIds = r.references.map((x) => x.id);
  if (refIds.length)
    add(
      "Reference order",
      Boolean(
        selected &&
          refIds.every(Boolean) &&
          JSON.stringify(selected.references) === JSON.stringify(refIds),
      ),
      JSON.stringify(selected?.references),
    );
  const submissions = calls.filter((x) => x.model === selected?.endpoint);
  if (e.noText && r.case.brand?.approvedLines?.length) {
    const brand = r.case.brand;
    const conflicts = (brand.designMd ?? "").match(/#[0-9a-f]{6}\b/gi) ?? [];
    const excluded = [
      ...(brand.approvedLines ?? []),
      ...conflicts.filter(
        (color) =>
          !brand.colors.some(
            (saved) => saved.toLowerCase() === color.toLowerCase(),
          ),
      ),
    ];
    const leaked = excluded.filter((text) =>
      submissions.some((call) =>
        call.payload.prompt?.toLowerCase().includes(text.toLowerCase()),
      ),
    );
    add(
      "Unlettered brand prompt isolation",
      submissions.length > 0 && !leaked.length,
      leaked.join(", ") ||
        "No approved copy or conflicting design colors in submitted image prompts",
    );
  }
  if (refIds.length && !e.cutout) {
    const matched = submissions.some(
      (x) =>
        x.payload.references?.length === refIds.length &&
        x.payload.references.every((ref, index) => {
          const expected = r.references[index];
          const id = ref.name.replace(/^(layout|style)-/, "").split(".")[0];
          return (
            id === expected.id &&
            (expected.role === "layout" ||
              expected.role === "logo" ||
              ref.sha256 === expected.hash)
          );
        }),
    );
    add(
      "Submitted reference bytes and order",
      matched,
      "Matched the actual fal upload sequence to fixture IDs",
    );
  }
  for (const ref of r.references)
    add(
      "Reference hash " + ref.role,
      hash(await readFile(local(dir, ref.file))) === ref.hash,
      ref.file,
    );
  add(
    "Requested resolution",
    selected?.settings.resolution === e.resolution,
    String(selected?.settings.resolution ?? "Missing"),
  );
  add(
    "Prompt snapshot",
    Boolean(
      (selected?.snapshot as { finalPrompt?: string } | undefined)?.finalPrompt,
    ),
    "Effective submitted text",
  );
  if (r.case.surface === "cuso") {
    add(
      "Style selection",
      Boolean(
        r.pick?.chosenJobId &&
          r.pick.chosenJobId === r.finalJobId &&
          r.pick.candidateJobIds.length >= 3,
      ),
      r.pick?.reason ?? "Missing",
    );
    add(
      "Delivered export",
      r.artifacts.some((a) => a.role === "export"),
      "Post attachment",
    );
  }
  if (r.case.suites.includes("studio-10")) {
    const verdicts = e.exports
      ? r.artifacts.filter((a) => a.role === "export").map((a) => a.verdict)
      : [(r.judge as { verdict?: unknown } | undefined)?.verdict];
    add(
      "Calibrated visual evidence",
      verdicts.length > 0 && verdicts.every(Boolean),
      "One independent grade per delivered placement",
    );
    for (const result of verdicts) {
      if (!result) continue;
      const verdict = result as {
        overall: number;
        criteria: Record<string, { score: number }>;
      };
      const dimensions = Object.values(verdict.criteria).map((c) => c.score);
      add(
        "Calibration threshold",
        verdict.overall >= 4.5 &&
          dimensions.length === 6 &&
          Math.min(...dimensions) > 3,
        `Overall ${verdict.overall}, lowest dimension ${Math.min(...dimensions)}`,
      );
    }
  }
  if (e.exports)
    add(
      "Finished placements",
      e.exports.every((p) =>
        r.artifacts.some((a) => a.placement === p && a.verdict),
      ),
      e.exports.join(", "),
    );
  const finals = r.artifacts.filter(
    (a) =>
      a.role === "export" ||
      (a.role === "source" && a.file.startsWith(r.finalJobId + "-")),
  );
  add(
    "Image evidence",
    finals.length > 0,
    finals.map((x) => x.role).join(", "),
  );
  const review = r.artifacts.filter(
    (a) =>
      finals.includes(a) || (r.case.surface === "cuso" && a.role === "source"),
  );
  for (const a of review) {
    const job = r.jobs.find((j) => a.file.startsWith(j.id + "-")) ?? selected;
    const label =
      a.role === "source" && job && job.id !== r.finalJobId
        ? "candidate " + job.id
        : a.role;
    const path = local(dir, a.file);
    try {
      if (a.sha256)
        add(
          label + " checksum",
          hash(await readFile(path)) === a.sha256,
          "Captured bytes",
        );
      const image = sharp(path);
      const m = await image.metadata();
      if (e.cutout && a.role === "source") {
        const sku = r.references.find((ref) => ref.role === "sku");
        if (!sku) throw Error("Missing cutout fixture");
        const product = await sharp(local(dir, sku.file))
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const frame = await sharp(path)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        let x0 = product.info.width,
          y0 = product.info.height,
          x1 = -1,
          y1 = -1;
        for (let y = 0; y < product.info.height; y++)
          for (let x = 0; x < product.info.width; x++) {
            if (product.data[(y * product.info.width + x) * 4 + 3]! <= 8)
              continue;
            x0 = Math.min(x0, x);
            y0 = Math.min(y0, y);
            x1 = Math.max(x1, x);
            y1 = Math.max(y1, y);
          }
        const left = Math.floor((frame.info.width - (x1 - x0 + 1)) / 2);
        const visibleHeight = y1 - y0 + 1;
        const baseline =
          selected?.settings.groundedProduct === true
            ? Math.min(0.86, 0.55 + visibleHeight / (2 * frame.info.height))
            : 0.86;
        const top = Math.floor(frame.info.height * baseline) - visibleHeight;
        let opaque = 0,
          matched = 0;
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            const i = (y * product.info.width + x) * 4;
            if (product.data[i + 3] !== 255) continue;
            opaque++;
            const j = ((top + y - y0) * frame.info.width + left + x - x0) * 4;
            if (
              product.data
                .subarray(i, i + 4)
                .equals(frame.data.subarray(j, j + 4))
            )
              matched++;
          }
        add(
          "Opaque cutout pixels",
          opaque > 0 && matched === opaque,
          matched + "/" + opaque,
        );
        add(
          "Setting-only backdrop",
          r.artifacts.some((a) => a.role === "backdrop") &&
            submissions.every((c) => !c.payload.references?.length),
          "Stored backdrop and no product reference sent to provider",
        );
      }
      const stats = await image.removeAlpha().stats();
      add(
        label + " non-stub",
        stats.channels.some((ch) => ch.max > ch.min),
        "Decoded pixel range",
      );
      const minimumEdge = { "0.5K": 512, "1K": 1024, "2K": 2048 }[e.resolution];
      add(
        label + " resolution tier",
        Math.max(m.width, m.height) >= minimumEdge,
        Math.max(m.width, m.height) + "px long edge",
      );
      add(label + " format", m.format === e.format, m.format ?? "Unknown");
      const ratio = a.placement ?? e.aspectRatio;
      const copy = a.placement ? (r.case.brand?.approvedLines ?? []) : e.lines;
      const [w, h] = ratio.split(":").map(Number);
      add(
        label + " aspect",
        r.case.suites?.includes("studio-10")
          ? m.width * h === m.height * w
          : Math.abs(m.width / m.height / (w / h) - 1) <= 0.011,
        m.width + " × " + m.height,
      );
      if (e.parent && a.role === "source") {
        const parent = r.references.find((ref) => ref.role === "parent");
        const geometry = parent
          ? await sharp(local(dir, parent.file)).metadata()
          : undefined;
        add(
          "Parent pixel dimensions",
          geometry?.width === m.width && geometry?.height === m.height,
          m.width + " × " + m.height,
        );
        add(
          "Delivered lineage",
          Boolean(r.parentId && a.parentId === r.parentId),
          a.parentId ?? "Missing",
        );
      }
      const size = calls.find((c) => c.model === job?.endpoint)?.payload
        .image_size;
      if (!a.placement && size?.width && size.height)
        add(
          label + " exact provider canvas",
          size.width === m.width && size.height === m.height,
          size.width + " × " + size.height,
        );
      add(
        label + " placement ≥1080px",
        e.resolution === "2K" ? Math.min(m.width, m.height) >= 1080 : null,
        Math.min(m.width, m.height) >= 1080
          ? "Ready"
          : "Below placement minimum (informational)",
      );
      const review = await inspectStudioPixels(
        await readFile(path),
        ratio,
        {
          requiredLines: copy,
          lineLock: copy.length === 1 ? "single" : "multiple",
          safeArea: e.safeArea,
        },
        true,
      ).catch(() => undefined);
      let lines = review?.lines;
      if (a.overlayAudit) {
        const audit = a.overlayAudit;
        add(
          label + " complete logo layer",
          audit.logoPixels > 0 && audit.retainedLogoPixels === audit.logoPixels,
          audit.retainedLogoPixels + "/" + audit.logoPixels,
        );
        add(
          label + " localized headline",
          audit.headlinePixels > 0 && audit.headlineInsideBand,
          audit.headlinePixels + " changed pixels",
        );
        add(label + " complete frame OCR", null, JSON.stringify(lines));
        // Compare copy after removing only unchanged logo pixels. A legitimate mark may itself contain letters.
        lines = await ocr(local(dir, audit.copyAuditFile));
      }
      if (review) {
        for (const finding of review.findings)
          add(
            label + " " + finding.id,
            finding.pass,
            finding.pass === null
              ? "Insufficient pixel evidence"
              : JSON.stringify(finding),
          );
        add(label + " OCR word boxes", null, JSON.stringify(review.words));
      }
      add(
        label + " exact copy",
        lines
          ? exactText(copy, lines, !copy.length && e.noText, e.allowedText)
          : false,
        lines ? JSON.stringify(lines) : "Bundled English OCR failed",
      );
    } catch {
      add(label + " decode", false, "Missing or invalid image");
    }
  }
  return checks;
}
const css =
  "body{margin:2rem auto;padding:0 1rem;max-width:84rem;font:16px/1.5 system-ui;color:#18342c;background:#fafbf8}h1,h2{line-height:1.15}section{border-top:1px solid #becbc0;padding:1.4rem 0}.scroll{overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:.55rem;text-align:left;border-bottom:1px solid #c6d3ca}.images,.pair{display:flex;flex-wrap:wrap;gap:1rem}.pair>div{flex:1;min-width:min(100%,16rem)}figure{margin:.5rem 0}img{background:#e8ebe7;max-width:100%;width:18rem;max-height:24rem;object-fit:contain}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto}label,button{display:inline-block;margin:.4rem;padding:.3rem}.failed{color:#982e1c}";
const page = (title: string, body: string) =>
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
  esc(title) +
  "</title><style>" +
  css +
  "</style><main><h1>" +
  esc(title) +
  "</h1>" +
  body +
  "</main></html>";
const details = (label: string, value: unknown) =>
  "<details><summary>" +
  esc(label) +
  "</summary><pre>" +
  esc(JSON.stringify(value, null, 2)) +
  "</pre></details>";
async function figure(dir: string, file: string, label: string) {
  const bytes = await readFile(local(dir, file));
  const m = await sharp(bytes).metadata();
  if (!["png", "jpeg", "webp"].includes(m.format))
    throw Error("Unsupported raster");
  const preview = await sharp(bytes)
    .rotate()
    .resize(1000, 1000, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "white" })
    .jpeg({ quality: 85 })
    .toBuffer();
  return (
    '<figure><img alt="' +
    esc(label) +
    '" src="data:image/' +
    "jpeg;base64," +
    preview.toString("base64") +
    '"><figcaption>' +
    esc(label) +
    "</figcaption></figure>"
  );
}
async function load(dir: string, score = true) {
  const manifest = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  const rows: { r: Evidence; dir: string; checks: Check[] }[] = [];
  for (const id of manifest.cases) {
    const folder = local(dir, id);
    const r: Evidence = JSON.parse(
      await readFile(join(folder, "result.json"), "utf8"),
    );
    rows.push({
      r,
      dir: folder,
      checks: score ? await inspect(r, folder) : [],
    });
  }
  return { manifest, rows };
}
async function figures(dir: string, entries: { file: string; role: string }[]) {
  const html = [];
  for (const f of entries) {
    try {
      html.push(await figure(dir, f.file, f.role));
    } catch {
      html.push('<p class="failed">Unreadable ' + esc(f.role) + "</p>");
    }
  }
  return '<div class="images">' + html.join("") + "</div>";
}
export async function renderRun(dir: string) {
  const { manifest, rows } = await load(dir);
  let cards = "",
    table = "";
  for (const { r, dir: folder, checks } of rows) {
    const failures = checks.filter((c) => c.pass === false);
    const status =
      r.status === "completed" ? (failures.length ? "fail" : "pass") : r.status;
    const judge = r.judge as
      | {
          verdict?: {
            overall: number;
            criteria?: Record<string, { score: number; reason: string }>;
          };
        }
      | undefined;
    const rubric = Object.entries(judge?.verdict?.criteria ?? {});
    const review = rubric.length
      ? "<h3>Visual review · " +
        esc(judge?.verdict?.overall) +
        " / 5</h3><dl>" +
        rubric
          .map(
            ([dimension, grade]) =>
              "<dt><strong>" +
              esc(dimension.replaceAll("_", " ")) +
              " · " +
              esc(grade.score) +
              "/5</strong></dt><dd>" +
              esc(grade.reason) +
              "</dd>",
          )
          .join("") +
        "</dl>"
      : "";
    const cells = [
      r.case.id,
      r.case.surface,
      r.jobs.map((j) => j.model).join(", "),
      status,
      r.status === "completed" ? String(failures.length) : "—",
      judge?.verdict?.overall ?? "—",
      r.elapsedMs === undefined ? "—" : (r.elapsedMs / 1000).toFixed(1),
      r.reservedUsd?.toFixed(4) ?? "—",
    ];
    table +=
      "<tr>" +
      cells
        .map((v, i) =>
          i === 0
            ? '<th scope="row">' + esc(v) + "</th>"
            : "<td>" + esc(v) + "</td>",
        )
        .join("") +
      "</tr>";
    cards +=
      "<section><h2>" +
      esc(r.case.brand ? r.case.brand.name + " · " + r.case.id : r.case.id) +
      "</h2><p>" +
      esc(r.case.prompt) +
      "</p>" +
      (await figures(folder, [...r.references, ...r.artifacts])) +
      review +
      "<ul>" +
      checks
        .map(
          (c) =>
            '<li class="' +
            (c.pass === false ? "failed" : "") +
            '">' +
            esc(
              (c.pass === null ? "Info" : c.pass ? "Pass" : "Fail") +
                " · " +
                c.name +
                " · " +
                c.detail,
            ) +
            "</li>",
        )
        .join("") +
      "</ul>" +
      details("Provider prompts, settings and lineage", r.jobs) +
      details("Provider requests and budget reservations", r.provider) +
      details("Tool and model events", r.events) +
      details("Visual rubric", r.judge ?? "Unscored") +
      "</section>";
    await writeFile(
      join(folder, "checks.json"),
      JSON.stringify(checks, null, 2),
    );
  }
  const heads = [
    "Case",
    "Surface",
    "Image models",
    "Status",
    "Failed checks",
    "Rubric / 5",
    "Seconds",
    "Reserved USD",
  ];
  await writeFile(
    join(dir, "report.html"),
    page(
      "Studio visual evaluations",
      "<p>" +
        esc(manifest.label) +
        " · " +
        esc(manifest.sha) +
        " · " +
        esc(manifest.mode) +
        "</p><p>" +
        esc(manifest.preflight) +
        '</p><div class="scroll" tabindex="0" role="region" aria-label="Case summary"><table><thead><tr>' +
        heads.map((h) => '<th scope="col">' + h + "</th>").join("") +
        "</tr></thead><tbody>" +
        table +
        "</tbody></table></div>" +
        cards,
    ),
  );
  return rows.every(
    ({ r, checks }) =>
      r.status === "completed" && checks.every((check) => check.pass !== false),
  );
}
export async function compare(a: string, b: string, out: string) {
  const [left, right] = await Promise.all([load(a, false), load(b, false)]);
  const key: Record<string, string[]> = {};
  let body = "";
  for (const l of left.rows) {
    const r = right.rows.find((x) => x.r.case.id === l.r.case.id);
    if (!r) continue;
    const order = randomInt(2) ? [l, r] : [r, l];
    key[l.r.case.id] = order.map((x) => (x === l ? a : b));
    const panels = [];
    for (const [i, x] of order.entries()) {
      const final =
        x.r.artifacts.find((f) => f.role === "export") ??
        x.r.artifacts.find((f) =>
          f.file.startsWith(x.r.finalJobId + "-source"),
        );
      panels.push(
        "<div><h3>" +
          "AB"[i] +
          "</h3>" +
          (final
            ? await figure(x.dir, final.file, "Delivered image")
            : "No delivered image") +
          "</div>",
      );
    }
    body +=
      '<section data-id="' +
      esc(l.r.case.id) +
      '"><h2>' +
      esc(l.r.case.id) +
      "</h2><p>" +
      esc(l.r.case.prompt) +
      "</p>" +
      (await figures(l.dir, l.r.references)) +
      '<div class="pair">' +
      panels.join("") +
      '</div><label>Preference <select><option value="">Unreviewed</option><option>A</option><option>B</option><option>Tie</option><option>Neither</option></select></label><label>Reason <input></label></section>';
  }
  if (!Object.keys(key).length) throw Error("No matching case IDs");
  const script =
    '<button id="save">Export verdicts</button><script>const key=' +
    JSON.stringify(key).replaceAll("<", "\\u003c") +
    ';document.getElementById("save").onclick=()=>{const verdicts=Array.from(document.querySelectorAll("section"),s=>({id:s.dataset.id,pick:s.querySelector("select").value,reason:s.querySelector("input").value,arms:key[s.dataset.id]}));const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(verdicts,null,2)],{type:"application/json"}));a.download="verdicts.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};</script>';
  await writeFile(out, page("Blind visual comparison", body + script));
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const [mode, a, b, out] = process.argv.slice(2);
  if (mode === "--compare" && a && b)
    await compare(
      resolve(a),
      resolve(b),
      resolve(out ?? join(a, "comparison.html")),
    );
  else if (mode && !a) await renderRun(resolve(mode));
  else
    throw Error(
      "Pass a run directory or --compare runA runB [comparison.html]",
    );
}
