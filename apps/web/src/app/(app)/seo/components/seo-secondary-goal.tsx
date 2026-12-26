"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import { SEO_BRIEF_ACTIONS, SEO_SECONDARY_ACTIONS } from "./seo-brief-model";
import { SeoField, SeoSelect, seoFieldHelpId } from "./seo-form-fields";
import type { useSeoSetupGoal } from "./use-seo-setup-goal";

/** The same editor in the goal disclosure and in advanced setup. */
export function SeoGoalFields({
  goal,
}: {
  goal: ReturnType<typeof useSeoSetupGoal>;
}) {
  const t = useTranslations("App.Seo");
  const main = useId();
  const secondary = useId();
  const option = (value: string) => ({
    value,
    label: t(`brief.actions.${value.replaceAll(" ", "_")}`),
  });
  return (
    <>
      <SeoField id={main} label={t("setup.goal.question")}>
        <SeoSelect
          id={main}
          value={goal.action ?? "automatic"}
          onValueChange={(value) =>
            goal.choose(SEO_BRIEF_ACTIONS.find((a) => a === value) ?? null)
          }
          options={[
            { value: "automatic", label: t("setup.goal.autoOption") },
            ...SEO_BRIEF_ACTIONS.map(option),
          ]}
        />
      </SeoField>
      {goal.chooseSecondary && goal.action && goal.action !== "none" && (
        <SeoField
          id={secondary}
          label={t("brief.secondaryAction")}
          help={t("brief.secondaryHint")}
        >
          <SeoSelect
            id={secondary}
            describedBy={seoFieldHelpId(secondary)}
            value={goal.secondaryAction ?? "remove"}
            onValueChange={(value) =>
              goal.chooseSecondary?.(
                SEO_SECONDARY_ACTIONS.find((a) => a === value),
              )
            }
            options={[
              { value: "remove", label: t("brief.unset") },
              ...SEO_SECONDARY_ACTIONS.filter((a) => a !== goal.action).map(
                option,
              ),
            ]}
          />
        </SeoField>
      )}
    </>
  );
}
