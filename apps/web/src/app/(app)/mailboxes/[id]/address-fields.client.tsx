"use client";

import { useTranslations } from "next-intl";
import { type KeyboardEvent, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ChipRemoveButton } from "@/components/ui/chip-remove-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Core's limit across To, Cc and Bcc. */
export const MAX_RECIPIENTS = 10;

/** What one field holds: `typed` goes out too, so it is never dropped. */
export interface AddressList {
  added: string[];
  typed: string;
}

export const NO_ADDRESSES: AddressList = { added: [], typed: "" };

/** Every address once, however its letters are cased. */
function unique(addresses: string[]): string[] {
  const seen = new Set<string>();
  return addresses.filter((address) => {
    const key = address.toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}

export function addressesOf({ added, typed }: AddressList): string[] {
  return unique([...added, typed.trim()].filter(Boolean));
}

/** A saved list, to go on with. */
export const listOf = (added: string[]): AddressList => ({ added, typed: "" });

/** What a draft can be saved with: a half-typed address waits for its end. */
export const completeOf = (list: AddressList): string[] =>
  addressesOf(list).filter((address) =>
    /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address),
  );

/** The copies of an email as Core takes them: no list when it is empty. */
export function copiesOf(cc: AddressList, bcc: AddressList) {
  const lists = { cc: addressesOf(cc), bcc: addressesOf(bcc) };
  return {
    ...(lists.cc.length > 0 && { cc: lists.cc }),
    ...(lists.bcc.length > 0 && { bcc: lists.bcc }),
  };
}

/** A comma or semicolon ends an address. What is not one stays to be fixed. */
function readTyped(added: string[], value: string): AddressList {
  const parts = value.split(/[,;]/);
  const last = parts.pop() ?? "";
  const isAddress = (part: string) => /^[^\s@<>"]+@[^\s@<>"]+$/.test(part);
  const ended = parts.map((part) => part.trim()).filter(Boolean);
  return {
    added: unique([...added, ...ended.filter(isAddress)]),
    typed: [...ended.filter((part) => !isAddress(part)), last.trimStart()].join(
      ", ",
    ),
  };
}

interface AddressFieldProps {
  id: string;
  label: string;
  hint?: string;
  list: AddressList;
  onChange: (list: AddressList) => void;
  isLocked: boolean;
  isRequired?: boolean;
  autoFocus?: boolean;
}

/** Several plain addresses: each one a chip, the next one typed below. */
export function AddressField({
  id,
  label,
  hint,
  list,
  onChange,
  isLocked,
  isRequired = false,
  autoFocus,
}: AddressFieldProps) {
  const t = useTranslations("App.Mailboxes.Addresses");

  function add() {
    const input = document.getElementById(id);
    if (!(input instanceof HTMLInputElement)) return;
    input.focus();
    if (list.typed.trim() && input.reportValidity())
      onChange({ added: addressesOf(list), typed: "" });
  }

  function handleKeyDown(event: KeyboardEvent) {
    // With Cmd or Ctrl it sends, which is the form's.
    if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return;
    // Enter ends an address and never sends the email.
    event.preventDefault();
    if (!isLocked) add();
  }

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {list.added.length > 0 ? (
        <ul aria-label={label} className="flex flex-wrap gap-2">
          {list.added.map((address) => (
            <li
              key={address}
              className="bg-muted inline-flex min-h-10 max-w-full items-center rounded-full ps-3 text-sm md:min-h-7"
            >
              <bdi className={isLocked ? "pe-3 break-all" : "break-all"}>
                {address}
              </bdi>
              {isLocked ? null : (
                <ChipRemoveButton
                  aria-label={t("remove", { address })}
                  onClick={() => {
                    onChange({
                      ...list,
                      added: list.added.filter((other) => other !== address),
                    });
                    // The button that had the focus is gone.
                    document.getElementById(id)?.focus();
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Input
          id={id}
          type="email"
          autoComplete="off"
          autoFocus={autoFocus}
          required={isRequired && list.added.length === 0}
          readOnly={isLocked}
          aria-describedby={hint ? `${id}-hint` : undefined}
          value={list.typed}
          onChange={(event) =>
            onChange(readTyped(list.added, event.target.value))
          }
          onKeyDown={handleKeyDown}
        />
        <Button
          type="button"
          variant="secondary"
          aria-label={t("addTo", { field: label })}
          disabled={isLocked || !list.typed.trim()}
          onClick={add}
        >
          {t("add")}
        </Button>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="text-muted-foreground text-sm">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

interface CopyFieldsProps {
  cc: AddressList;
  bcc: AddressList;
  onChange: (lists: { cc?: AddressList; bcc?: AddressList }) => void;
  /** Everyone the email reaches, To included. */
  count: number;
  isLocked: boolean;
}

/** Cc and Bcc, each behind a button until it is wanted or filled. */
export function CopyFields({
  cc,
  bcc,
  onChange,
  count,
  isLocked,
}: CopyFieldsProps) {
  const t = useTranslations("App.Mailboxes.Addresses");
  const id = useId();
  const lists = { cc, bcc };
  const [open, setOpen] = useState({
    cc: addressesOf(cc).length > 0,
    bcc: addressesOf(bcc).length > 0,
  });
  const fields = ["cc", "bcc"] as const;
  const closed = fields.filter((field) => !open[field]);
  // "Reply all" fills a closed one: nobody it goes to stays hidden.
  const filled = closed.find((field) => lists[field].added.length > 0);
  if (filled) setOpen({ ...open, [filled]: true });

  return (
    <>
      {fields.map((field) =>
        open[field] ? (
          <AddressField
            key={field}
            id={`${id}-${field}`}
            label={t(field)}
            hint={field === "bcc" ? t("bccHint") : undefined}
            list={lists[field]}
            onChange={(list) => onChange({ [field]: list })}
            isLocked={isLocked}
            // Opened by its button; a filled one was there before.
            autoFocus={addressesOf(lists[field]).length === 0}
          />
        ) : null,
      )}
      {/* Disabled, not gone, while locked: a draft conflict moves nothing. */}
      {closed.length > 0 ? (
        <div className="flex gap-2">
          {closed.map((field) => (
            <Button
              key={field}
              type="button"
              size="sm"
              variant="ghost"
              disabled={isLocked}
              aria-label={t("open", { field: t(field) })}
              onClick={() => setOpen({ ...open, [field]: true })}
            >
              {t(field)}
            </Button>
          ))}
        </div>
      ) : null}
      {count > MAX_RECIPIENTS ? (
        <p role="alert" className="text-destructive text-sm">
          {t("limit", { max: MAX_RECIPIENTS })}
        </p>
      ) : null}
    </>
  );
}
