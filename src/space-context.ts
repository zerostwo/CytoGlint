// Standalone desktop builds and the original owner retain their existing browser keys.
export const spaceId =
  typeof document === "undefined"
    ? ""
    : document.querySelector<HTMLMetaElement>('meta[name="flow-space"]')
        ?.content || "";
export const accountChannel = spaceId && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("flow-account") : undefined;
export const spaceKey = (key: string) =>
  !spaceId || spaceId === "owner" ? key : `ff:${spaceId}:${key}`;
export const preferences = {
  getItem: (key: string) => localStorage.getItem(spaceKey(key)),
  setItem: (key: string, value: string) =>
    localStorage.setItem(spaceKey(key), value),
  removeItem: (key: string) => localStorage.removeItem(spaceKey(key)),
};

// A tab holding an old experiment must never save into a newly signed-in account.
export function spaceFetch(path: string, init?: RequestInit) {
  if (!path.startsWith("/api/")) return fetch(path, init);
  const headers = new Headers(init?.headers);
  headers.set("X-Flow-Client", "ff174-r1");
  if (spaceId) headers.set("X-Flow-Space", spaceId);
  return fetch(path, { ...init, headers });
}
