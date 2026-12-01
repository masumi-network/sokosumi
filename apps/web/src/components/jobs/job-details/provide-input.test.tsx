import type { Job, SokosumiNetwork } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { getJobQueryKey } from "@/queries/jobs";
import type { JobEvent } from "./job-details-events.utils";
import JobDetailsProvideInput from "./provide-input";

const callbacks = vi.hoisted(() => [] as (() => void)[]);
vi.mock("@/lib/actions/job/get-job.action", () => ({ getJob: vi.fn() }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@sokosumi/masumi/schemas", () => ({
  normalizeAndValidateInputSchema: () => ({}),
}));
vi.mock("@/lib/schemas/job", () => ({
  flattenInputs: () => [{ id: "field" }],
}));
vi.mock("@/lib/utils/job-input-transformers", () => ({
  getReadonlyNoneInputValues: () => ({}),
}));
vi.mock("@/hooks/use-inputs", () => ({
  useInputs: () => ({ isGrouped: false, flatInputs: [] }),
}));
vi.mock("@/hooks/use-os-detection", () => ({
  useOSDetection: () => ({ os: "MacOS", isMobile: false }),
}));
vi.mock("@/hooks/use-provide-job-input", () => ({
  useProvideJobInput: ({ onSuccess }: { onSuccess: () => void }) => {
    callbacks.push(onSuccess);
    return { handleSubmit: async () => {}, isSubmitting: false };
  },
}));
vi.mock("@/components/job-input/job-inputs-flat-form", () => ({
  JobInputsFlatForm: () => null,
}));
vi.mock("@/components/job-input/job-inputs-grouped-form", () => ({
  JobInputsGroupedForm: () => null,
}));

it("invalidates only the captured Job when input completes after a Network change", async () => {
  let network: SokosumiNetwork = "mainnet";
  const client = new QueryClient();
  const job = { id: "same" } as Job;
  const main = getJobQueryKey(job.id, "mainnet");
  const preprod = getJobQueryKey(job.id, "preprod");
  client.setQueryData(main, job);
  client.setQueryData(preprod, job);
  const content = () => (
    <QueryClientProvider client={client}>
      <CoreNetworkProvider network={network}>
        <JobDetailsProvideInput
          job={job}
          event={{ id: "event", inputSchema: "{}" } as JobEvent}
        />
      </CoreNetworkProvider>
    </QueryClientProvider>
  );
  const view = render(content());
  const complete = callbacks.at(-1)!;
  network = "preprod";
  view.rerender(content());
  await act(async () => complete());
  expect(client.getQueryState(main)?.isInvalidated).toBe(true);
  expect(client.getQueryState(preprod)?.isInvalidated).toBe(false);
  view.unmount();
  client.clear();
  callbacks.length = 0;
});
