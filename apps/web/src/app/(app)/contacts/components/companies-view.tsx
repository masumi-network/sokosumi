"use client";
import type { ContactCompany, ContactCompanyList } from "@sokosumi/core-client";
import { ArrowDown, Building2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import {
  coreErrorOf,
  replaceVisibleSelection,
} from "@/app/contacts/contacts-view";
import { PageEmpty } from "@/components/common/page-empty";
import { ListTableSkeleton } from "@/components/list-page-skeleton";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { WARMTH_DOT } from "./company-header";
import { ContactListDialog } from "./contact-list-dialog";
import { Dot, ListChip } from "./contact-visuals";
import type { CompaniesState } from "./use-companies-state";

/**
 * One row per company the contacts work at, with the relationship there,
 * and the team's company lists. Opening a company shows its people.
 */
export function CompaniesView({
  state,
  onOpenCompany,
}: {
  state: CompaniesState;
  onOpenCompany: (name: string) => void;
}) {
  const t = useTranslations("App.Contacts.companies");
  const tc = useTranslations("App.Contacts.company");
  const te = useTranslations("App.Contacts.errors");
  const tp = useTranslations("App.PageSearch");
  const format = useFormatter();
  const { companies, rows, total, listsById, currentList } = state;
  const { search, setSearch, resultsLoading, sort, setSort } = state;
  const { selected, setSelected, allSelected, dialog, setDialog } = state;
  const selection = new Set(selected);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {currentList?.description ? (
        <p className="text-muted-foreground truncate text-sm">
          {currentList.description}
        </p>
      ) : null}
      <div
        className={cn("relative min-w-0", searchResultsClass(resultsLoading))}
      >
        <SearchResultsLoadingBar loading={resultsLoading} />
        {companies.isPending ? (
          <div role="status">
            <span className="sr-only">{t("loading")}</span>
            <ListTableSkeleton />
          </div>
        ) : companies.error ? (
          <PageEmpty
            kind="error"
            title={t("loadFailed")}
            description={coreErrorOf(companies.error).message ?? te("load")}
            action={
              <Button
                variant="outline"
                onClick={() => void companies.refetch()}
              >
                {t("retry")}
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          search.trim() ? (
            <PageEmpty
              kind="none"
              title={tp("noMatches")}
              description={tp("noMatchesDescription", { query: search.trim() })}
              action={
                <Button variant="outline" onClick={() => setSearch("")}>
                  {tp("clear")}
                </Button>
              }
            />
          ) : (
            <PageEmpty
              kind="first"
              icon={Building2}
              title={t("emptyTitle")}
              description={currentList ? t("emptyList") : t("empty")}
            />
          )
        ) : (
          <div className={LIST_BOX_CLASS}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 ps-4">
                    <Checkbox
                      aria-label={t("selectAll")}
                      checked={
                        allSelected
                          ? true
                          : selected.length
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          replaceVisibleSelection(
                            current,
                            selected,
                            checked === true ? rows.map((row) => row.id) : [],
                          ),
                        )
                      }
                    />
                  </TableHead>
                  <SortHead
                    label={t("columns.name")}
                    active={sort === "name"}
                    onSort={() => setSort("name")}
                  />
                  <SortHead
                    label={t("columns.people")}
                    active={sort === "people"}
                    onSort={() => setSort("people")}
                    className="text-end"
                  />
                  <TableHead className="hidden sm:table-cell">
                    {tc("warmth")}
                  </TableHead>
                  <SortHead
                    label={tc("lastContact")}
                    active={sort === "lastContact"}
                    onSort={() => setSort("lastContact")}
                    className="hidden sm:table-cell"
                  />
                  <TableHead className="hidden lg:table-cell">
                    {t("columns.industry")}
                  </TableHead>
                  <TableHead className="hidden md:table-cell">
                    {t("columns.lists")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((company) => (
                  <CompanyRow
                    key={company.id}
                    company={company}
                    selected={selection.has(company.id)}
                    onSelect={(checked) =>
                      setSelected((current) =>
                        checked
                          ? [...current, company.id]
                          : current.filter((id) => id !== company.id),
                      )
                    }
                    onOpen={() => onOpenCompany(company.name)}
                    lists={company.listIds.flatMap((id) => {
                      const list = listsById.get(id);
                      return list ? [list] : [];
                    })}
                    lastContact={
                      company.lastContactAt
                        ? format.relativeTime(
                            new Date(company.lastContactAt),
                            new Date(),
                          )
                        : tc("never")
                    }
                    warmth={tc(`warmthLevels.${company.warmth}`)}
                  />
                ))}
              </TableBody>
            </Table>
            {total > rows.length ? (
              <p className="text-muted-foreground border-t px-4 py-2 text-sm">
                {t("showing", { shown: rows.length, total })}
              </p>
            ) : null}
          </div>
        )}
      </div>
      {dialog?.kind === "list" ? (
        <ContactListDialog
          companies
          list={dialog.list}
          onClose={() => setDialog(null)}
          onSaved={(list) => {
            setDialog(null);
            void state.refresh();
            if (!dialog.list) state.changeList(list.id);
          }}
        />
      ) : null}
      <AlertDialog
        open={dialog?.kind === "deleteList"}
        onOpenChange={(isOpen) => !isOpen && setDialog(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("deleteTitle", {
                name: dialog?.kind === "deleteList" ? dialog.list.name : "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={(event) => {
                event.preventDefault();
                if (dialog?.kind === "deleteList")
                  void state.deleteList(dialog.list);
              }}
            >
              {t("deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SortHead({
  label,
  active,
  onSort,
  className,
}: {
  label: string;
  active: boolean;
  onSort: () => void;
  className?: string;
}) {
  return (
    <TableHead
      className={className}
      aria-sort={active ? "descending" : undefined}
    >
      <button
        type="button"
        onClick={onSort}
        className={cn(
          "hover:text-foreground inline-flex items-center gap-1",
          active && "text-foreground",
        )}
      >
        {label}
        {active ? <ArrowDown aria-hidden className="size-3.5" /> : null}
      </button>
    </TableHead>
  );
}

function CompanyRow({
  company,
  selected,
  onSelect,
  onOpen,
  lists,
  lastContact,
  warmth,
}: {
  company: ContactCompany;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onOpen: () => void;
  lists: ContactCompanyList[];
  lastContact: string;
  warmth: string;
}) {
  const t = useTranslations("App.Contacts.companies");
  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className="cursor-pointer"
      onClick={onOpen}
    >
      <TableCell className="ps-4" onClick={(event) => event.stopPropagation()}>
        <Checkbox
          aria-label={t("select", { name: company.name })}
          checked={selected}
          onCheckedChange={(checked) => onSelect(checked === true)}
        />
      </TableCell>
      <TableCell className="max-w-72">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
          className="grid min-w-0 text-start"
        >
          <span className="truncate font-medium">{company.name}</span>
          {company.domain ? (
            <span className="text-muted-foreground truncate text-xs">
              {company.domain}
            </span>
          ) : null}
        </button>
      </TableCell>
      <TableCell className="text-end tabular-nums">{company.people}</TableCell>
      <TableCell className="hidden sm:table-cell">
        <span className="inline-flex items-center gap-1.5">
          <Dot className={WARMTH_DOT[company.warmth]} />
          {warmth}
        </span>
      </TableCell>
      <TableCell className="text-muted-foreground hidden sm:table-cell">
        {lastContact}
      </TableCell>
      <TableCell className="text-muted-foreground hidden max-w-48 truncate lg:table-cell">
        {company.industry}
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <span className="flex max-w-80 gap-1 overflow-hidden">
          {lists.map((list) => (
            <ListChip key={list.id} name={list.name} color={list.color} />
          ))}
        </span>
      </TableCell>
    </TableRow>
  );
}
