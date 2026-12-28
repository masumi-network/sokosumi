"use client";

import { useState } from "react";
import type {
  ManagedGoogleAction,
  ManagedGoogleState,
} from "../lib/managed-google";
import { SubmitButton } from "./submit-button";

const INDUSTRIES = {
  ecommerce: "Online store",
  software: "Software",
  agency: "Agency",
  professional_services: "Professional services",
  education: "Education",
  hospitality: "Hospitality",
  local_services: "Local services",
  media: "Media",
  real_estate: "Real estate",
  nonprofit: "Nonprofit",
  other: "Other",
} satisfies Record<
  Extract<ManagedGoogleAction, { action: "apply" }>["industry"],
  string
>;

type Send = (action: ManagedGoogleAction) => Promise<ManagedGoogleState>;
export type RunManagedAction = (
  request: (send: Send) => Promise<void>,
) => Promise<void>;

export class VerificationError extends Error {}

function value(form: FormData, key: string) {
  return String(form.get(key) ?? "").trim();
}

async function upload(file: File, send: Send) {
  const contentType = file.type;
  if (
    !file.size ||
    (contentType !== "image/jpeg" &&
      contentType !== "image/png" &&
      contentType !== "application/pdf")
  ) {
    throw new VerificationError("Choose a nonempty PDF, JPG or PNG file.");
  }
  const { upload } = await send({ action: "upload", contentType });
  if (!upload)
    throw new VerificationError("Could not start the upload. Try again.");
  if (file.size > upload.maxBytes) {
    throw new VerificationError(
      `Choose a file up to ${(upload.maxBytes / 1024 / 1024).toFixed(1)} MB.`,
    );
  }
  const response = await fetch(upload.url, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  }).catch(() => null);
  if (!response?.ok)
    throw new VerificationError(
      "The upload failed. Check the file and try again.",
    );
  return upload.token;
}

function files(form: FormData, name: string) {
  return form
    .getAll(name)
    .filter(
      (file): file is File => typeof file !== "string" && Boolean(file.name),
    );
}

async function documentToken(form: FormData, name: string, send: Send) {
  const [file] = files(form, name);
  return file ? upload(file, send) : undefined;
}

function DocumentField({
  name,
  label,
  required,
  multiple,
}: {
  name: string;
  label: string;
  required?: boolean;
  multiple?: boolean;
}) {
  return (
    <label className="ads-form-field">
      {label}
      <span className="note">PDF, JPG or PNG</span>
      <input
        type="file"
        name={name}
        required={required}
        multiple={multiple}
        accept="application/pdf,image/jpeg,image/png"
      />
    </label>
  );
}

function Address() {
  return (
    <label className="ads-form-field">
      Registered address (optional)
      <textarea
        name="registeredAddress"
        autoComplete="street-address"
        rows={3}
        minLength={10}
        maxLength={500}
      />
    </label>
  );
}

function ContactEmail() {
  return (
    <label className="ads-form-field">
      Contact email
      <input
        required
        name="contactEmail"
        type="email"
        autoComplete="email"
        spellCheck={false}
        maxLength={254}
      />
    </label>
  );
}

export function GoogleApplication({
  website,
  run,
}: {
  website: string;
  run: RunManagedAction;
}) {
  const [business, setBusiness] = useState(true);
  const [country, setCountry] = useState("");
  const us = country === "US";
  async function apply(form: FormData) {
    await run(async (send) => {
      const industry = Object.keys(INDUSTRIES).find(
        (key): key is keyof typeof INDUSTRIES =>
          key === value(form, "industry"),
      );
      if (!industry || !form.has("acceptFee"))
        throw new VerificationError(
          "Choose an industry and confirm you can apply.",
        );
      const legalName = value(form, "legalName");
      await send({
        action: "apply",
        entityType: business ? "business" : "individual",
        legalName,
        country,
        industry,
        contactName: business ? value(form, "contactName") : legalName,
        contactEmail: value(form, "contactEmail"),
        ...(business && {
          vatId: value(form, "vatId"),
          registeredAddress: value(form, "registeredAddress") || undefined,
          registrationDocument: await documentToken(
            form,
            "registrationDocument",
            send,
          ),
          taxCertificate: us
            ? await documentToken(form, "taxCertificate", send)
            : undefined,
        }),
        acceptFee: true,
      });
    });
  }

  return (
    <form
      className="paid-panel"
      aria-label="Advertiser details"
      action={apply}
      onReset={(event) => event.preventDefault()}
    >
      <p>Use the legal details for {website}. You’ll get a code by email.</p>
      <fieldset>
        <legend>Who is advertising?</legend>
        <div className="ads-actions">
          <label>
            <input
              type="radio"
              name="entityType"
              value="business"
              checked={business}
              onChange={() => setBusiness(true)}
            />{" "}
            Business
          </label>
          <label>
            <input
              type="radio"
              name="entityType"
              value="individual"
              checked={!business}
              onChange={() => setBusiness(false)}
            />{" "}
            Individual
          </label>
        </div>
      </fieldset>
      <label className="ads-form-field" key={String(business)}>
        {business ? "Registered business name" : "Full legal name"}
        <input
          required
          name="legalName"
          autoComplete={business ? "organization" : "name"}
          minLength={2}
          maxLength={business ? 200 : 120}
        />
      </label>
      <div className="ads-form">
        <label className="ads-form-field">
          Country code (e.g. US or DE)
          <input
            required
            name="country"
            autoComplete="country"
            value={country}
            onChange={(event) => setCountry(event.target.value.toUpperCase())}
            pattern="[A-Z]{2}"
            maxLength={2}
            spellCheck={false}
          />
        </label>
        <label className="ads-form-field">
          Industry
          <select required name="industry" defaultValue="">
            <option value="" disabled>
              Choose an industry
            </option>
            {Object.entries(INDUSTRIES).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {business ? (
        <>
          <label className="ads-form-field">
            {us ? "Employer identification number (EIN)" : "Tax or VAT number"}
            <input
              required
              name="vatId"
              minLength={4}
              maxLength={40}
              spellCheck={false}
            />
          </label>
          {us ? (
            <DocumentField
              name="taxCertificate"
              label="IRS EIN letter (CP 575 or 147C)"
              required
            />
          ) : null}
          <Address />
          <DocumentField
            name="registrationDocument"
            label="Business registration (optional)"
          />
          <label className="ads-form-field">
            Contact name
            <input
              required
              name="contactName"
              autoComplete="name"
              minLength={2}
              maxLength={120}
            />
          </label>
        </>
      ) : null}
      <ContactEmail />
      <label>
        <input type="checkbox" name="acceptFee" required /> I’m authorized to
        apply for a managed Google Ads account and share these details with
        Zernio and Google. Zernio’s current fee is 0% of ad spend.
      </label>
      <SubmitButton className="button">Send application</SubmitButton>
    </form>
  );
}

export function GoogleVerification({
  state,
  run,
}: {
  state: ManagedGoogleState;
  run: RunManagedAction;
}) {
  const [note, setNote] = useState("");
  if (state.status === "email") {
    return (
      <>
        <form
          className="paid-panel"
          aria-label="Verify contact email"
          action={(form) =>
            run(async (send) => {
              await send({ action: "verify", code: value(form, "code") });
            })
          }
          onReset={(event) => event.preventDefault()}
        >
          <label className="ads-form-field">
            Six-digit code sent to {state.email || "your contact email"}
            <input
              name="code"
              required
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
            />
          </label>
          <div className="ads-actions">
            <SubmitButton className="button" name="verify">
              Verify email
            </SubmitButton>
            <SubmitButton
              className="button button-ghost"
              formAction={() =>
                run(async (send) => {
                  await send({ action: "resend" });
                })
              }
              formNoValidate
            >
              Resend code
            </SubmitButton>
          </div>
        </form>
        <details>
          <summary>Change email address</summary>
          <form
            className="paid-panel"
            aria-label="Update contact email"
            action={(form) =>
              run(async (send) => {
                await send({
                  action: "email",
                  contactEmail: value(form, "contactEmail"),
                });
              })
            }
            onReset={(event) => event.preventDefault()}
          >
            <ContactEmail />
            <SubmitButton className="button button-secondary">
              Send code to new email
            </SubmitButton>
          </form>
        </details>
      </>
    );
  }
  if (state.status === "info" && state.question) {
    const question = state.question;
    return (
      <form
        className="paid-panel"
        aria-label="Answer review question"
        action={(form) =>
          run(async (send) => {
            const documents: string[] = [];
            const selected = files(form, "documents");
            if (selected.length > 3)
              throw new VerificationError("Choose up to three documents.");
            for (const file of selected)
              documents.push(await upload(file, send));
            await send({
              action: "answer",
              question,
              note: value(form, "note"),
              documents,
            });
          })
        }
        onReset={(event) => event.preventDefault()}
      >
        <label className="ads-form-field">
          Your answer
          <textarea
            required
            name="note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            minLength={2}
            maxLength={2000}
            rows={4}
          />
        </label>
        <DocumentField
          name="documents"
          label="Up to three documents (optional)"
          multiple
        />
        <SubmitButton className="button">Send answer</SubmitButton>
      </form>
    );
  }
  if (state.status === "documents") {
    return (
      <form
        className="paid-panel"
        aria-label="Advertiser documents"
        action={(form) =>
          run(async (send) => {
            await send({
              action: "documents",
              registeredAddress: value(form, "registeredAddress") || undefined,
              registrationDocument: await documentToken(
                form,
                "registrationDocument",
                send,
              ),
              representativeId: await documentToken(
                form,
                "representativeId",
                send,
              ),
            });
          })
        }
        onReset={(event) => event.preventDefault()}
      >
        {state.needs?.includes("registration_document") ? (
          <DocumentField
            name="registrationDocument"
            label="Business registration"
            required
          />
        ) : null}
        {state.needs?.includes("representative_id") ? (
          <DocumentField
            name="representativeId"
            label="Representative’s ID"
            required
          />
        ) : null}
        <Address />
        <SubmitButton className="button">Send documents</SubmitButton>
      </form>
    );
  }
  if (state.status === "google" && state.link) {
    return (
      <a
        className="button"
        href={state.link}
        target="_blank"
        rel="noopener noreferrer"
      >
        Verify with Google (opens a new tab)
      </a>
    );
  }
  if (state.status === "approved") {
    return (
      <form
        aria-label="Open managed account"
        action={() =>
          run(async (send) => {
            await send({ action: "open" });
          })
        }
      >
        <SubmitButton className="button">
          Open managed Google Ads account
        </SubmitButton>
      </form>
    );
  }
  return null;
}
