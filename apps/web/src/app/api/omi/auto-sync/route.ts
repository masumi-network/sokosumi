import { isOmiBetaUserEmail } from "@sokosumi/utils";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/auth.server";
import { CoreApiRequestError } from "@/lib/clients/core.client";
import { omiService } from "@/lib/services/omi.service";

export async function POST() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isOmiBetaUserEmail(session.user.email)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const result = await omiService.sync();
    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    const status = error instanceof CoreApiRequestError ? error.status : 500;
    const message =
      error instanceof Error ? error.message : "Failed to sync Omi";
    return NextResponse.json({ error: message }, { status });
  }
}
