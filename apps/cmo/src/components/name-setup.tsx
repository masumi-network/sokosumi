"use client";

import { useActionState } from "react";

import type { NameFormState } from "../app/name-actions";
import { useFocusFirstInvalid } from "../hooks/effects/use-focus-first-invalid";
import { AGENT_NAME } from "../lib/agent";
import { CusoVideo } from "./cuso";
import { FormAlert, FormField } from "./form-field";
import { Logo } from "./logo";
import { SubmitButton } from "./submit-button";

interface NameSetupProps {
  saveName: (
    previous: NameFormState,
    formData: FormData,
  ) => Promise<NameFormState>;
  signOut: () => Promise<void>;
}

const INITIAL_STATE: NameFormState = {
  attempt: 0,
  firstName: "",
  lastName: "",
  errors: {},
};

/**
 * Hiring Cuso's name step (ADR 0051), before the hire form (ADR 0065), for
 * a person whose sign-up gave no valid first and last name.
 */
export function NameSetup({ saveName, signOut }: NameSetupProps) {
  const [state, formAction] = useActionState(saveName, INITIAL_STATE);
  const { errors } = state;
  const formRef = useFocusFirstInvalid(state.attempt);

  return (
    <main className="name-setup">
      <div className="name-setup-brand">
        <Logo lockup="stacked" className="ob-logo" />
      </div>
      <div className="name-setup-inner">
        <div className="name-setup-lead">
          <CusoVideo
            clip="idle"
            fallback="friendly"
            alt={`${AGENT_NAME} waving hello`}
            size={160}
            className="name-setup-cuso"
          />
          <h1>What is your name?</h1>
          <p className="muted">So {AGENT_NAME} knows who he's working with.</p>
        </div>
        {/* Sign out skips validation: the empty required fields would
            otherwise block leaving. */}
        <form
          key={state.attempt}
          ref={formRef}
          className="name-setup-card fields"
        >
          <FormAlert message={errors.form} />
          <FormField
            id="first-name"
            name="firstName"
            label="First name"
            required
            autoComplete="given-name"
            defaultValue={state.firstName}
            error={errors.firstName}
          />
          <FormField
            id="last-name"
            name="lastName"
            label="Last name"
            required
            autoComplete="family-name"
            defaultValue={state.lastName}
            error={errors.lastName}
          />
          <div className="name-setup-actions">
            <SubmitButton className="button" formAction={formAction}>
              Continue
            </SubmitButton>
            {/* Leaving is possible, not the second choice of the first screen. */}
            <SubmitButton
              className="button button-ghost button-small"
              formAction={signOut}
              formNoValidate
            >
              Not you? Sign out
            </SubmitButton>
          </div>
        </form>
      </div>
    </main>
  );
}
