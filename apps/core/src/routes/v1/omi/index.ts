import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountPostOmiDailySummary from "./daily-summary/post.js";
import mountGetOmi from "./get.js";
import mountPostOmiSync from "./sync/post.js";

const app = new OpenAPIHonoWithAuth();

mountGetOmi(app);
mountPostOmiSync(app);
mountPostOmiDailySummary(app);

export default app;
