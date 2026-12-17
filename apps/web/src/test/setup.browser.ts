import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import "../app/globals.css";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(cleanup);
