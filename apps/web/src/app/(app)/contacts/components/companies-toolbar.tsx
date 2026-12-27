"use client";
import { ListMinus, ListPlus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { LIST_COLOR_DOT } from "@/app/contacts/contacts-view";
import { PageSearchField } from "@/components/page-search-field";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Dot } from "./contact-visuals";
import { ListsMenu } from "./contacts-views-bar";
import type { CompaniesState } from "./use-companies-state";

const CONTROL = "h-10 md:h-8";

/** The page header's search while it shows companies. */
export function CompaniesSearch({ state }: { state: CompaniesState }) {
  const t = useTranslations("App.Contacts.companies");
  return (
    <PageSearchField
      inHeader
      aria-label={t("search")}
      placeholder={t("searchPlaceholder")}
      value={state.search}
      maxLength={200}
      loading={state.searchPending}
      onValueChange={state.setSearch}
    />
  );
}

/** The team's company lists, in the page header. */
export function CompaniesFilters({ state }: { state: CompaniesState }) {
  const t = useTranslations("App.Contacts.companies");
  const { allLists, listId, currentList, changeList, setDialog } = state;
  return (
    <>
      <ListsMenu
        companies
        view={listId ?? ""}
        onViewChange={changeList}
        lists={allLists}
        onNewList={() => setDialog({ kind: "list" })}
        onEditList={(list) => setDialog({ kind: "list", list })}
        onDeleteList={(list) => setDialog({ kind: "deleteList", list })}
      />
      {currentList ? (
        <Button
          size="sm"
          variant="ghost"
          className={CONTROL}
          onClick={() => changeList(null)}
        >
          <X aria-hidden className="size-4" />
          {t("allCompanies")}
        </Button>
      ) : null}
    </>
  );
}

/** What a selection of companies can do, in place of the filters. */
export function CompaniesBulkBar({ state }: { state: CompaniesState }) {
  const t = useTranslations("App.Contacts.companies");
  const { allLists, currentList, changeMembers, selected } = state;
  const { setDialog, setSelected } = state;
  const removable = currentList
    ? [currentList, ...allLists.filter((list) => list.id !== currentList.id)]
    : allLists;

  return (
    <div
      role="toolbar"
      aria-label={t("bulkLabel")}
      className="flex min-w-0 items-center gap-1"
    >
      <span className="me-2 shrink-0 text-sm font-medium tabular-nums">
        {t("selected", { count: selected.length })}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" className={cn(CONTROL, "shrink-0")}>
            <ListPlus aria-hidden className="size-4" />
            {t("addToList")}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {allLists.map((list) => (
            <DropdownMenuItem
              key={list.id}
              onClick={() =>
                void changeMembers(
                  list,
                  { add: selected },
                  t("addedToList", {
                    count: selected.length,
                    list: list.name,
                  }),
                )
              }
            >
              <Dot className={LIST_COLOR_DOT[list.color]} />
              {list.name}
            </DropdownMenuItem>
          ))}
          {allLists.length === 0 ? (
            <DropdownMenuItem onClick={() => setDialog({ kind: "list" })}>
              <ListPlus aria-hidden className="size-4" />
              {t("newList")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {removable.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              className={cn(CONTROL, "shrink-0")}
            >
              <ListMinus aria-hidden className="size-4" />
              {t("removeFromList")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {removable.map((list) => (
              <DropdownMenuItem
                key={list.id}
                onClick={() =>
                  void changeMembers(
                    list,
                    { remove: selected },
                    t("removedFromList", {
                      count: selected.length,
                      list: list.name,
                    }),
                  )
                }
              >
                <Dot className={LIST_COLOR_DOT[list.color]} />
                {list.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        className={cn(CONTROL, "shrink-0")}
        onClick={() => setSelected([])}
      >
        <X aria-hidden className="size-4" />
        {t("clearSelection")}
      </Button>
    </div>
  );
}
