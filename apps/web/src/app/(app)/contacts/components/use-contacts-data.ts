"use client";
import type { Contact, ContactDetail } from "@sokosumi/core-client";
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { CONTACT_PRESETS } from "@/app/contacts/contacts-view";
import { useSession } from "@/lib/auth/auth.client";
import {
  type CompanyQuery,
  type ContactQuery,
  contactsService,
} from "@/lib/services/contacts.client";

export const CONTACTS_KEY = ["contacts"] as const;
export const CONTACT_LISTS_KEY = ["contact-lists"] as const;
export const CONTACT_ORGANIZATIONS_KEY = ["contact-organizations"] as const;
export const CONTACT_MAP_KEY = ["contact-map"] as const;
export const CONTACT_COMPANY_KEY = ["contact-company"] as const;
export const CONTACT_BREAKDOWN_KEY = ["contact-breakdown"] as const;
export const CONTACT_DUPLICATES_KEY = ["contact-duplicates"] as const;
export const COMPANIES_KEY = ["contact-companies"] as const;
export const COMPANY_LISTS_KEY = ["contact-company-lists"] as const;
export const CONTACT_QUIET_KEY = ["contact-quiet"] as const;
export const contactKey = (id: string) => ["contact", id] as const;

const PAGE_SIZE = 50;

/**
 * The workspace contacts are read in: its id, the reader's own id for the
 * personal workspace, or null while the session loads. Contacts queries are
 * keyed by it, so a workspace switch never shows the previous one's data.
 */
function useWorkspace(): string | null {
  const { data: session } = useSession();
  if (!session) return null;
  return session.session.activeOrganizationId ?? session.user.id;
}

/**
 * Keeps the previous result while loading, but never across workspaces, nor
 * between live and archived contacts: a live row must not offer Restore, an
 * archived one must not reach the editable grid.
 */
function keepPrevious<T>(
  previous: T | undefined,
  query: { queryKey: readonly unknown[] } | undefined,
  workspace: string | null,
  archived?: string,
): T | undefined {
  const filters = query?.queryKey[2] as { archived?: string } | undefined;
  return query?.queryKey[1] === workspace && filters?.archived === archived
    ? previous
    : undefined;
}

type ContactPage = Awaited<ReturnType<typeof contactsService.list>>;

export function useContactRows(query: ContactQuery) {
  const workspace = useWorkspace();
  return useInfiniteQuery({
    enabled: workspace !== null,
    queryKey: [...CONTACTS_KEY, workspace, query],
    queryFn: ({ pageParam }) =>
      contactsService.list({
        ...query,
        limit: PAGE_SIZE,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // Nor between Gone quiet and the rest: its rows offer a follow-up.
    placeholderData: (previous, last) =>
      (last?.queryKey[2] as ContactQuery | undefined)?.hasFollowUp ===
      query.hasFollowUp
        ? keepPrevious(previous, last, workspace, query.archived)
        : undefined,
  });
}

/** How many people went quiet, for the count that opens Gone quiet. */
export function useQuietCount() {
  const workspace = useWorkspace();
  return useQuery({
    enabled: workspace !== null,
    queryKey: [...CONTACT_QUIET_KEY, workspace],
    queryFn: () =>
      contactsService
        .list({ ...CONTACT_PRESETS.quiet, limit: 1 })
        .then((page) => page.total),
  });
}

/** Polls while Core looks places up, for at most this many times. */
const MAP_POLLS = 15;

/** The query's contacts by place; the order does not matter on a map. */
export function useContactMap(query: ContactQuery, enabled = true) {
  const { sort: _sort, direction: _direction, ...filters } = query;
  const workspace = useWorkspace();
  return useQuery({
    enabled: enabled && workspace !== null,
    queryKey: [...CONTACT_MAP_KEY, workspace, filters],
    queryFn: () => contactsService.map(filters),
    placeholderData: (previous, last) =>
      keepPrevious(previous, last, workspace, filters.archived),
    refetchInterval: ({ state }) =>
      (state.data?.pending ?? 0) > 0 && state.dataUpdateCount < MAP_POLLS
        ? 2_000
        : false,
  });
}

/** The most groups Core returns at once; a full page means there are more. */
export const DUPLICATE_GROUP_LIMIT = 200;

/** Groups of contacts that look like one person, for the whole workspace. */
export function useContactDuplicates() {
  const workspace = useWorkspace();
  return useQuery({
    enabled: workspace !== null,
    queryKey: [...CONTACT_DUPLICATES_KEY, workspace],
    queryFn: () => contactsService.duplicates({ limit: DUPLICATE_GROUP_LIMIT }),
  });
}

export function useContactLists() {
  const workspace = useWorkspace();
  return useQuery({
    enabled: workspace !== null,
    queryKey: [...CONTACT_LISTS_KEY, workspace],
    queryFn: () => contactsService.lists(),
  });
}

/** The Companies table: one row per company, by `query`. */
export function useCompanies(query: CompanyQuery, enabled: boolean) {
  const workspace = useWorkspace();
  return useQuery({
    enabled: enabled && workspace !== null,
    queryKey: [...COMPANIES_KEY, workspace, query],
    queryFn: () => contactsService.companies(query),
    placeholderData: (previous, last) =>
      keepPrevious(previous, last, workspace),
  });
}

export function useCompanyLists(enabled = true) {
  const workspace = useWorkspace();
  return useQuery({
    enabled: enabled && workspace !== null,
    queryKey: [...COMPANY_LISTS_KEY, workspace],
    queryFn: () => contactsService.companyLists(),
  });
}

/** The biggest companies, or Core's matches for `search` among all of them. */
export function useContactOrganizations(search: string) {
  const workspace = useWorkspace();
  return useQuery({
    enabled: workspace !== null,
    queryKey: [...CONTACT_ORGANIZATIONS_KEY, workspace, search],
    queryFn: () => contactsService.organizations(search || undefined),
    placeholderData: (previous, last) =>
      keepPrevious(previous, last, workspace),
  });
}

const OVERVIEW = [
  "stage",
  "organization",
  "location",
  "knownBy",
  "lastContact",
];

/** A list's overview: its people split by stage, company, place, teammate, recency. */
export function useContactBreakdown(query: ContactQuery, enabled: boolean) {
  const { sort: _sort, direction: _direction, ...filters } = query;
  const workspace = useWorkspace();
  return useQuery({
    enabled: enabled && workspace !== null,
    queryKey: [...CONTACT_BREAKDOWN_KEY, workspace, filters],
    queryFn: () => contactsService.breakdown(filters, OVERVIEW),
    placeholderData: (previous, last) =>
      keepPrevious(previous, last, workspace),
  });
}

/** The company `name` belongs to, in full: facts, people, teammates, touchpoints. */
export function useContactCompany(name: string | null) {
  const workspace = useWorkspace();
  return useQuery({
    enabled: !!name && workspace !== null,
    queryKey: [...CONTACT_COMPANY_KEY, workspace, name],
    queryFn: async () => {
      const company = await contactsService.companyNamed(name as string);
      return company ? contactsService.company(company.id) : null;
    },
  });
}

export interface Teammate {
  id: string;
  name: string;
  image: string | null;
}

/** Who can own a contact: the workspace's members, or just the reader. */
export function useTeammates(): { teammates: Teammate[] } {
  const { data: session } = useSession();
  const organizationId = session?.session.activeOrganizationId ?? null;
  const members = useQuery({
    enabled: !!organizationId,
    queryKey: ["contact-teammates", organizationId],
    queryFn: () => contactsService.members(organizationId as string),
    staleTime: 5 * 60_000,
  });
  const teammates: Teammate[] =
    members.data?.map((member) => ({
      id: member.user.id,
      name: member.user.name,
      image: member.user.image,
    })) ??
    (session
      ? [
          {
            id: session.user.id,
            name: session.user.name,
            image: session.user.image ?? null,
          },
        ]
      : []);
  return { teammates };
}

/** Puts a saved contact everywhere it is shown, without a refetch. */
export function writeContact(cache: QueryClient, contact: Contact) {
  cache.setQueriesData<InfiniteData<ContactPage>>(
    { queryKey: CONTACTS_KEY },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          contacts: page.contacts.map((item) =>
            item.id === contact.id ? contact : item,
          ),
        })),
      },
  );
  cache.setQueriesData<ContactDetail>(
    { queryKey: contactKey(contact.id) },
    (detail) => detail && { ...detail, ...contact },
  );
}

/** After a write whose effects reach counts, lists or other rows. */
export async function refreshContacts(cache: QueryClient, contactId?: string) {
  await Promise.all([
    cache.invalidateQueries({ queryKey: CONTACTS_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_LISTS_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_ORGANIZATIONS_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_MAP_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_COMPANY_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_BREAKDOWN_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_DUPLICATES_KEY }),
    cache.invalidateQueries({ queryKey: CONTACT_QUIET_KEY }),
    cache.invalidateQueries({ queryKey: COMPANIES_KEY }),
    cache.invalidateQueries({ queryKey: COMPANY_LISTS_KEY }),
    contactId
      ? cache.invalidateQueries({ queryKey: contactKey(contactId) })
      : null,
    contactId
      ? cache.invalidateQueries({ queryKey: ["contact-timeline", contactId] })
      : null,
  ]);
}
