import { connection } from "next/server";
import { TablesPage } from "@/app/drive/tables/tables-page";

export const instant = false;

export default async function TablesRoute() {
  await connection();
  return <TablesPage />;
}
