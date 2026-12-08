import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, it } from "vitest";

it("does not request an iframe's src, and still gives it a document", async () => {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const remote = document.createElement("iframe");
  remote.src = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const blank = document.createElement("iframe");
  document.body.append(remote, blank);

  await window.happyDOM.waitUntilComplete();
  server.close();

  expect(requests).toBe(0);
  expect(blank.contentDocument?.body).toBeTruthy();
});
