/** Calls the shop's API. Throws an Error with the message to show when it says no. */
export async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    ...(options.body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(options.body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
