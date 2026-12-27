"use client";
import type { ContactCompanyList } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { parseAsString, useQueryState } from "nuqs";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useDebounce } from "use-debounce";
import { coreErrorOf } from "@/app/contacts/contacts-view";
import { getEnvPublicConfig } from "@/config/env.public";
import type { CompanyQuery } from "@/lib/services/contacts.client";
import { contactsService } from "@/lib/services/contacts.client";
import { previewSearchHits } from "@/lib/utils/page-search";
import {
  COMPANIES_KEY,
  COMPANY_LISTS_KEY,
  useCompanies,
  useCompanyLists,
} from "./use-contacts-data";

/** Core returns at most this many companies per read. */
const LIMIT = 500;

type CompanySort = NonNullable<CompanyQuery["sort"]>;
type CompaniesDialog =
  | { kind: "list"; list?: ContactCompanyList }
  | { kind: "deleteList"; list: ContactCompanyList };

/**
 * The Companies layout's state: the page header holds its search, lists and
 * bulk actions, the table under it shows the rows.
 */
export function useCompaniesState(enabled: boolean) {
  const t = useTranslations("App.Contacts.companies");
  const cache = useQueryClient();
  const [listId, setListId] = useQueryState("companyList", parseAsString);
  const [search, setSearch] = useState("");
  const [debouncedSearch] = useDebounce(
    search.trim(),
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
  );
  const [sort, setSort] = useState<CompanySort>("people");
  const [selectedIds, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<CompaniesDialog | null>(null);
  const lists = useCompanyLists(enabled);
  const allLists = lists.data ?? [];
  const currentList = allLists.find((list) => list.id === listId) ?? null;
  const query: CompanyQuery = {
    sort,
    limit: LIMIT,
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(currentList ? { listId: currentList.id } : {}),
  };
  const companies = useCompanies(query, enabled);
  const loaded = companies.data?.companies ?? [];
  const searchPending =
    search.trim() !== debouncedSearch || companies.isFetching;
  // A background refetch keeps the list as it is; only rows for another search fade.
  const resultsLoading =
    search.trim() !== debouncedSearch || companies.isPlaceholderData;
  const rows = useMemo(
    () =>
      previewSearchHits(
        loaded,
        search,
        search.trim() !== debouncedSearch || companies.isPlaceholderData,
        (company) => ({
          primary: [company.name],
          secondary: [company.domain, company.industry],
        }),
      ),
    [loaded, search, debouncedSearch, companies.isPlaceholderData],
  );
  const total = companies.data?.total ?? 0;
  const listsById = new Map(allLists.map((list) => [list.id, list]));
  const selection = new Set(selectedIds);
  const selected = rows
    .filter((row) => selection.has(row.id))
    .map((row) => row.id);
  const allSelected = rows.length > 0 && selected.length === rows.length;

  function changeList(next: string | null) {
    void setListId(next);
    setSelected([]);
  }

  async function refresh() {
    await Promise.all([
      cache.invalidateQueries({ queryKey: COMPANIES_KEY }),
      cache.invalidateQueries({ queryKey: COMPANY_LISTS_KEY }),
    ]);
  }

  async function changeMembers(
    list: ContactCompanyList,
    change: { add?: string[]; remove?: string[] },
    done: string,
  ) {
    try {
      await contactsService.changeCompanyMembers(list.id, change);
      toast.success(done);
      if (change.remove?.length && list.id === currentList?.id) setSelected([]);
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("saveFailed"));
    } finally {
      await refresh();
    }
  }

  async function deleteList(list: ContactCompanyList) {
    try {
      await contactsService.deleteCompanyList(list.id);
      if (listId === list.id) changeList(null);
      setDialog(null);
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("saveFailed"));
    } finally {
      await refresh();
    }
  }

  return {
    allLists,
    listsById,
    listId,
    currentList,
    changeList,
    changeMembers,
    deleteList,
    refresh,
    search,
    setSearch,
    searchPending,
    resultsLoading,
    sort,
    setSort,
    companies,
    rows,
    total,
    selected,
    setSelected,
    allSelected,
    dialog,
    setDialog,
  };
}

export type CompaniesState = ReturnType<typeof useCompaniesState>;
