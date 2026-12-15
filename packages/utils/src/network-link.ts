export const NETWORK_QUERY_PARAM = "network";

export function withNetworkQuery(
  link: string,
  network?: "mainnet" | "preprod" | null,
): string {
  if (network == null) {
    return link;
  }
  if (network !== "mainnet" && network !== "preprod") {
    throw new RangeError("Expected the mainnet or preprod Network");
  }

  const fragmentIndex = link.indexOf("#");
  const pathAndQuery =
    fragmentIndex === -1 ? link : link.slice(0, fragmentIndex);
  const fragment = link.slice(pathAndQuery.length);
  const queryIndex = pathAndQuery.indexOf("?");
  const path =
    queryIndex === -1 ? pathAndQuery : pathAndQuery.slice(0, queryIndex);
  const rawQuery = queryIndex === -1 ? "" : pathAndQuery.slice(queryIndex + 1);
  const parts = rawQuery === "" ? [] : rawQuery.split("&");
  const nextEntry = `${NETWORK_QUERY_PARAM}=${network}`;
  const nextParts: string[] = [];
  let replaced = false;

  for (const part of parts) {
    if (part === "") {
      continue;
    }
    const eqIndex = part.indexOf("=");
    const key = eqIndex === -1 ? part : part.slice(0, eqIndex);
    if (key === NETWORK_QUERY_PARAM) {
      if (!replaced) {
        nextParts.push(nextEntry);
        replaced = true;
      }
      continue;
    }
    nextParts.push(part);
  }

  if (!replaced) {
    nextParts.push(nextEntry);
  }

  return `${path}?${nextParts.join("&")}${fragment}`;
}
