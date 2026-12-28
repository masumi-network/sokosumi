import { jsonErrorResponse } from "@/helpers/openapi";

export const contactListErrors = {
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
  404: jsonErrorResponse("List not found"),
  409: jsonErrorResponse("Name taken, list in use, or a concurrent change"),
  422: jsonErrorResponse("Invalid list"),
};
