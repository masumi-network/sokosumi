import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import {
  type DanglingAclCandidate,
  type PublicArchiveCatalog,
  REQUIRED_PUBLIC_EXTENSIONS,
} from "../network-rehearsal/outside-surface.js";
import { placementRecord } from "../network-rehearsal/record.js";

const DATABASE_CATALOG_OID = "1262";
const NAMESPACE_CATALOG_OID = "2615";
const EXTENSION_CATALOG_OID = "3079";
const PREAMBLE_DESCS = new Set(["ENCODING", "STDSTRINGS", "SEARCHPATH"]);
const K_OFFSET_NO_DATA = 3;
const K_OFFSET_POS_NOT_SET = 1;

export class ArchiveError extends Error {}

export interface CustomArchiveTocEntry {
  dumpId: number;
  hadDumper: number;
  tableoid: string;
  oid: string;
  tag: string;
  desc: string;
  section: number;
  defn: string;
  dropStmt: string;
  copyStmt: string;
  namespace: string | null;
  tablespace: string | null;
  tableam: string | null;
  relkind: number;
  owner: string | null;
  withOids: string;
  deps: string[];
  dataState: number;
  offset: bigint;
}

export interface ParsedCustomArchive {
  version: [number, number, number];
  compressionAlgorithm: number;
  databaseName: string;
  remoteVersion: string;
  dumpVersion: string;
  entries: CustomArchiveTocEntry[];
}

export interface RetainedReleaseArchiveItem {
  subjectKey: string;
  desc: string;
  owner: string;
  defn: string;
  tablespace: string;
  tableam: string;
}

export interface AttributedPublicArchive {
  retained: RetainedReleaseArchiveItem[];
  outsideSubjects: string[];
  presentRequiredExtensions: string[];
  hasPublicSchemaEntry: boolean;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : Number(a !== b);
}

export function parsePg17CustomArchive(
  buffer: Buffer,
  side: "target" | "expected" = "target",
): ParsedCustomArchive {
  if (
    buffer.length < 12 ||
    buffer.subarray(0, 5).toString("ascii") !== "PGDMP"
  ) {
    throw new ArchiveError(
      `pg_dump self-check failed for schema public (${side})`,
    );
  }

  let pos = 5;
  const ensure = (bytes: number) => {
    if (pos + bytes > buffer.length) {
      throw new ArchiveError(`Truncated pg_dump custom archive (${side})`);
    }
  };

  ensure(7);
  const vmaj = buffer[pos++];
  const vmin = buffer[pos++];
  const vrev = buffer[pos++];
  const intSize = buffer[pos++];
  const offSize = buffer[pos++];
  const format = buffer[pos++];
  const compressionAlgorithm = buffer[pos++];

  if (format !== 1) {
    throw new ArchiveError(`Expected custom pg_dump archive format (${side})`);
  }
  if (vmaj !== 1 || vmin !== 16) {
    throw new ArchiveError(
      `Unsupported pg_dump archive version ${String(vmaj)}.${String(vmin)}.${String(vrev)} (${side})`,
    );
  }
  if (intSize < 1 || intSize > 8 || offSize < 1 || offSize > 8) {
    throw new ArchiveError(`Invalid pg_dump integer sizing (${side})`);
  }

  const readInt = (): number => {
    ensure(1 + intSize);
    const sign = buffer[pos++];
    let value = 0;
    for (let i = 0; i < intSize; i++) {
      const b = buffer[pos++];
      if (b !== 0) value += b * 256 ** i;
    }
    return sign !== 0 ? -value : value;
  };

  const readStr = (): string | null => {
    const len = readInt();
    if (len < 0) return null;
    ensure(len);
    const value = buffer.subarray(pos, pos + len).toString("utf8");
    pos += len;
    return value;
  };

  const readExtraToc = (): { dataState: number; offset: bigint } => {
    ensure(1 + offSize);
    const dataState = buffer[pos++];
    let offset = 0n;
    for (let i = 0; i < offSize; i++) {
      offset |= BigInt(buffer[pos++]) << BigInt(8 * i);
    }
    return { dataState, offset };
  };

  // Skip the 7 struct tm fields in the header.
  for (let i = 0; i < 7; i++) readInt();
  const databaseName = readStr() ?? "";
  const remoteVersion = readStr() ?? "";
  const dumpVersion = readStr() ?? "";
  const tocCount = readInt();
  if (tocCount <= 0) {
    throw new ArchiveError(
      `pg_dump self-check failed for schema public (${side})`,
    );
  }

  const entries: CustomArchiveTocEntry[] = [];
  for (let i = 0; i < tocCount; i++) {
    const dumpId = readInt();
    const hadDumper = readInt();
    const tableoid = readStr() ?? "0";
    const oid = readStr() ?? "0";
    const tag = readStr() ?? "";
    const desc = readStr() ?? "";
    const section = readInt();
    const defn = readStr() ?? "";
    const dropStmt = readStr() ?? "";
    const copyStmt = readStr() ?? "";
    const namespace = readStr();
    const tablespace = readStr();
    const tableam = readStr();
    const relkind = readInt();
    const owner = readStr();
    const withOids = readStr() ?? "false";
    const deps: string[] = [];
    for (;;) {
      const dep = readStr();
      if (dep === null) break;
      deps.push(dep);
    }
    const { dataState, offset } = readExtraToc();
    entries.push({
      dumpId,
      hadDumper,
      tableoid,
      oid,
      tag,
      desc,
      section,
      defn,
      dropStmt,
      copyStmt,
      namespace,
      tablespace,
      tableam,
      relkind,
      owner,
      withOids,
      deps,
      dataState,
      offset,
    });
  }

  return {
    version: [vmaj, vmin, vrev],
    compressionAlgorithm,
    databaseName,
    remoteVersion,
    dumpVersion,
    entries,
  };
}

interface ResolvedTocSubject {
  subjectKey: string;
  partition: "release" | "outside" | "excluded";
  columnTags?: Record<string, string>;
}

function normalizeOwner(owner: string | null, dbOwnerName: string): string {
  if (!owner) return "";
  if (owner === dbOwnerName) return "@datdba@";
  return owner;
}

export function attributePublicArchive(
  archive: ParsedCustomArchive,
  snapshotCatalog: PublicArchiveCatalog,
  options: {
    allowVerifiedOutside: boolean;
    side?: "target" | "expected";
  },
): AttributedPublicArchive {
  const side = options.side ?? "target";
  const tocById = new Map<string, CustomArchiveTocEntry>();
  const preambleIds = new Set<string>();
  const databaseIds = new Set<string>();

  for (const entry of archive.entries) {
    const id = String(entry.dumpId);
    if (tocById.has(id)) {
      throw new ArchiveError(`Duplicate TOC dumpId ${id} (${side})`);
    }
    tocById.set(id, entry);
    if (
      entry.tableoid === "0" &&
      entry.oid === "0" &&
      PREAMBLE_DESCS.has(entry.desc)
    ) {
      preambleIds.add(id);
    } else if (
      entry.tableoid === DATABASE_CATALOG_OID &&
      entry.desc === "DATABASE"
    ) {
      databaseIds.add(id);
    }
  }

  // Index same-snapshot dangling candidates by (namespace, desc, exact tag).
  const candidateIndex = new Map<string, DanglingAclCandidate[]>();
  for (const cand of snapshotCatalog.danglingCandidates) {
    const key = `${cand.namespace}\0${cand.desc}\0${cand.tag}`;
    const list = candidateIndex.get(key);
    if (list) list.push(cand);
    else candidateIndex.set(key, [cand]);
  }
  const claimedDangling = new Set<string>();

  const resolvedByDumpId = new Map<string, ResolvedTocSubject>();
  const presentRequiredExtensions = new Set<string>();
  let hasPublicSchemaEntry = false;

  // Pass 1: resolve all catalog-addressed TOC entries.
  for (const entry of archive.entries) {
    const id = String(entry.dumpId);
    if (preambleIds.has(id) || databaseIds.has(id)) continue;
    if (entry.tableoid === "0" && entry.oid === "0") continue;

    const addr =
      snapshotCatalog.objectsByAddress[`${entry.tableoid}:${entry.oid}`];
    if (!addr) {
      throw new ArchiveError(
        `Unknown TOC catalog address (${entry.tableoid},${entry.oid}) for ${entry.desc} (${side})`,
      );
    }

    if (
      entry.tableoid === NAMESPACE_CATALOG_OID &&
      entry.oid === snapshotCatalog.publicNamespaceOid
    ) {
      hasPublicSchemaEntry = true;
    }
    if (entry.tableoid === EXTENSION_CATALOG_OID) {
      for (const req of REQUIRED_PUBLIC_EXTENSIONS) {
        if (
          snapshotCatalog.requiredExtensionOids[req] === entry.oid &&
          entry.tag === req
        ) {
          presentRequiredExtensions.add(req);
        }
      }
    }

    let partition = addr.partition;
    if (addr.isPublicSchemaDefaultAcl && options.allowVerifiedOutside) {
      partition = "outside";
    }
    resolvedByDumpId.set(id, {
      subjectKey: addr.logicalKey,
      partition,
      columnTags: addr.columnTags,
    });
  }

  // Pass 2: resolve attachment entries (tableoid = 0, oid = 0) via TOC deps or
  // bijective same-snapshot catalog candidate matching when deps are unwritten.
  for (const entry of archive.entries) {
    const id = String(entry.dumpId);
    if (preambleIds.has(id) || databaseIds.has(id)) continue;
    if (entry.tableoid !== "0" || entry.oid !== "0") continue;

    const relevantDeps = entry.deps.filter((dep) => !preambleIds.has(dep));
    const hasUnwrittenDep =
      relevantDeps.length === 0 ||
      relevantDeps.some((dep) => !tocById.has(dep));

    if (!hasUnwrittenDep) {
      // Every dependency is present in the TOC. If all point to the ignored DATABASE entry,
      // classify under DATABASE:current; otherwise prefer primary catalog-addressed subjects
      // over sibling attachment entries (such as a column ACL also depending on its table ACL).
      if (relevantDeps.every((dep) => databaseIds.has(dep))) {
        resolvedByDumpId.set(id, {
          subjectKey: "DATABASE:current",
          partition: "release",
        });
        continue;
      }

      const primarySubjects = relevantDeps
        .filter((dep) => !databaseIds.has(dep))
        .map((dep) => ({ dep, subject: resolvedByDumpId.get(dep) }))
        .filter(
          (item): item is { dep: string; subject: ResolvedTocSubject } =>
            item.subject !== undefined,
        );

      const directAddrSubjects = primarySubjects.filter(({ dep }) => {
        const target = tocById.get(dep);
        return target !== undefined && target.tableoid !== "0";
      });
      const chosen =
        directAddrSubjects.length > 0 ? directAddrSubjects : primarySubjects;
      if (chosen.length === 0) {
        throw new ArchiveError(
          `Unattributable TOC attachment ${entry.desc} (${side})`,
        );
      }
      const partitions = new Set(chosen.map((c) => c.subject.partition));
      if (partitions.size > 1) {
        throw new ArchiveError(
          `Cross-boundary TOC attachment ${entry.desc} (${side})`,
        );
      }

      const primary = chosen[0].subject;
      let subjectKey =
        chosen.length === 1
          ? primary.subjectKey
          : chosen
              .map((c) => c.subject.subjectKey)
              .sort(cmp)
              .join("+");

      if (entry.tag.startsWith("COLUMN ")) {
        const colName = primary.columnTags?.[entry.tag];
        if (!colName) {
          throw new ArchiveError(
            `Unknown column attachment tag in TOC (${side})`,
          );
        }
        subjectKey = `${primary.subjectKey}:COLUMN:${colName}`;
      }

      resolvedByDumpId.set(id, {
        subjectKey,
        partition: primary.partition,
      });
      continue;
    }

    // Dangling unwritten dumpId path: bijective match on (namespace, desc, exact pg_dump tag).
    const ns = entry.namespace ?? "";
    const eligibleDangling =
      entry.desc === "ACL" ||
      (entry.desc === "COMMENT" && ns === "" && entry.tag === "SCHEMA public");
    if (!eligibleDangling) {
      throw new ArchiveError(
        `Unsupported dangling TOC attachment ${entry.desc} (${side})`,
      );
    }

    const lookupKey = `${ns}\0${entry.desc}\0${entry.tag}`;
    const matches = candidateIndex.get(lookupKey) ?? [];
    if (matches.length === 0) {
      throw new ArchiveError(
        `Unresolved dangling TOC attachment (${entry.desc}, 0 matches) (${side})`,
      );
    }
    if (matches.length > 1) {
      throw new ArchiveError(
        `Ambiguous dangling TOC attachment (${entry.desc}, ${String(matches.length)} matches) (${side})`,
      );
    }

    const matched = matches[0];
    const claimKey = `${matched.logicalKey}\0${entry.desc}`;
    if (claimedDangling.has(claimKey)) {
      throw new ArchiveError(
        `Duplicate dangling TOC attribution for ${entry.desc} (${side})`,
      );
    }
    claimedDangling.add(claimKey);

    // If any sibling dep was written in the TOC (e.g. a column ACL depending on its table ACL),
    // require its partition to agree with the matched catalog candidate.
    for (const dep of relevantDeps) {
      const sibling = resolvedByDumpId.get(dep);
      if (sibling && sibling.partition !== matched.partition) {
        throw new ArchiveError(
          `Conflicting partition on dangling TOC attachment (${side})`,
        );
      }
    }

    resolvedByDumpId.set(id, {
      subjectKey: matched.logicalKey,
      partition: matched.partition,
    });
  }

  const retained: RetainedReleaseArchiveItem[] = [];
  const outsideSubjects = new Set<string>();

  for (const entry of archive.entries) {
    const id = String(entry.dumpId);
    if (databaseIds.has(id)) continue;
    if (
      entry.dataState !== K_OFFSET_NO_DATA &&
      entry.dataState !== K_OFFSET_POS_NOT_SET
    ) {
      throw new ArchiveError(
        `Unexpected data block in schema-only archive for ${entry.desc} (${side})`,
      );
    }
    if (preambleIds.has(id)) {
      retained.push({
        subjectKey: `PREAMBLE:${entry.desc}`,
        desc: entry.desc,
        owner: "",
        defn: entry.defn,
        tablespace: "",
        tableam: "",
      });
      continue;
    }

    const resolved = resolvedByDumpId.get(id);
    if (!resolved) {
      throw new ArchiveError(`Unattributed TOC entry ${entry.desc} (${side})`);
    }
    if (resolved.partition === "excluded") continue;
    if (resolved.partition === "outside") {
      outsideSubjects.add(resolved.subjectKey);
      if (options.allowVerifiedOutside) continue;
    }

    const defn =
      resolved.subjectKey === "DATABASE:current"
        ? entry.defn.replaceAll(
            snapshotCatalog.databaseName,
            "@current_database@",
          )
        : entry.defn;

    retained.push({
      subjectKey: resolved.subjectKey,
      desc: entry.desc,
      owner: normalizeOwner(entry.owner, snapshotCatalog.dbOwnerName),
      defn,
      tablespace: entry.tablespace ?? "",
      tableam: entry.tableam ?? "",
    });
  }

  retained.sort(
    (a, b) =>
      cmp(a.subjectKey, b.subjectKey) ||
      cmp(a.desc, b.desc) ||
      cmp(a.owner, b.owner) ||
      cmp(a.defn, b.defn) ||
      cmp(a.tablespace, b.tablespace) ||
      cmp(a.tableam, b.tableam),
  );

  return {
    retained,
    outsideSubjects: [...outsideSubjects].sort(cmp),
    presentRequiredExtensions: [...presentRequiredExtensions].sort(cmp),
    hasPublicSchemaEntry,
  };
}

export function runPublicCustomDump(options: {
  cmd: readonly string[];
  urlHref: string;
  major: number;
  allowPlacementRecord: boolean;
  snapshot: string;
  side: "target" | "expected";
}): Buffer {
  const [program, ...prefix] = options.cmd;
  const args = [
    ...prefix,
    "--format=custom",
    "--schema-only",
    "--schema=public",
    "--extension=*",
    "--exclude-table=public._prisma_migrations",
  ];
  if (options.allowPlacementRecord) {
    args.push(
      `--exclude-table=${placementRecord.schema}.${placementRecord.name}`,
    );
  }
  if (options.major >= 18) args.push("--no-statistics");
  args.push(`--snapshot=${options.snapshot}`, options.urlHref);

  const result = spawnSync(program, args, {
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  if (result.error || result.signal || result.status !== 0) {
    throw new ArchiveError(
      `pg_dump failed for schema public (${options.side})`,
    );
  }
  return result.stdout;
}

export function comparePublicReleaseArchives(options: {
  targetDump: Buffer;
  expectedDump: Buffer;
  targetCatalog: PublicArchiveCatalog;
  expectedCatalog: PublicArchiveCatalog;
  allowVerifiedOutside: boolean;
  requirePublicSchemaEntry?: boolean;
}): { equal: boolean; reason: string | null } {
  const requirePublicSchema = options.requirePublicSchemaEntry !== false;
  const targetParsed = parsePg17CustomArchive(options.targetDump, "target");
  const expectedParsed = parsePg17CustomArchive(
    options.expectedDump,
    "expected",
  );

  const targetAttr = attributePublicArchive(
    targetParsed,
    options.targetCatalog,
    {
      allowVerifiedOutside: options.allowVerifiedOutside,
      side: "target",
    },
  );
  const expectedAttr = attributePublicArchive(
    expectedParsed,
    options.expectedCatalog,
    {
      allowVerifiedOutside: false,
      side: "expected",
    },
  );

  if (
    requirePublicSchema &&
    (!targetAttr.hasPublicSchemaEntry || !expectedAttr.hasPublicSchemaEntry)
  ) {
    return { equal: false, reason: "missing public schema TOC entry" };
  }

  for (const req of REQUIRED_PUBLIC_EXTENSIONS) {
    if (
      !targetAttr.presentRequiredExtensions.includes(req) ||
      !expectedAttr.presentRequiredExtensions.includes(req)
    ) {
      return {
        equal: false,
        reason: `missing required extension TOC entry: ${req}`,
      };
    }
  }

  if (!isDeepStrictEqual(targetAttr.retained, expectedAttr.retained)) {
    return { equal: false, reason: "schema dump differs" };
  }

  return { equal: true, reason: null };
}
