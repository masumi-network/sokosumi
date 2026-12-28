import { Resolver } from "node:dns/promises";

/** DNS answered that there is no such name, or no such record. */
const NO_RECORDS = new Set(["ENOTFOUND", "ENODATA"]);

async function records<T>(ask: Promise<T[]>): Promise<T[]> {
  try {
    return await ask;
  } catch (error) {
    if (NO_RECORDS.has((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}

/**
 * Whether mail to the domain can arrive: it has a mail server, or else an
 * address (RFC 5321), and does not say it takes none (RFC 7505). When DNS
 * fails, yes: only a clear answer stops an email.
 */
export async function domainTakesMail(domain: string): Promise<boolean> {
  const dns = new Resolver({ timeout: 2_000, tries: 1 });
  try {
    const servers = await records(dns.resolveMx(domain));
    if (servers.length > 0)
      return servers.some(({ exchange }) => !["", "."].includes(exchange));
    const addresses = await Promise.all([
      records(dns.resolve4(domain)),
      records(dns.resolve6(domain)),
    ]);
    return addresses.flat().length > 0;
  } catch {
    return true;
  }
}
