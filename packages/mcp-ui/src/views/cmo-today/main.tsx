import { mountCmoView } from "../../cmo/shell.tsx";
import { Today } from "./Today.tsx";
import { CmoTodayResult } from "./today.ts";

mountCmoView("today", {
  skeleton: "detail",
  schema: CmoTodayResult,
  refreshTool: "cuso_get_status",
  refreshArgs: { section: "overview" },
  children: (data, context) => <Today data={data} context={context} />,
});
