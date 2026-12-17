/** Hash-based routing. The main window uses #/today, #/settings, #/category/<name> etc. */

export type SimplePage =
  | "today"
  | "upcoming"
  | "overdue"
  | "all"
  | "completed"
  | "analytics"
  | "help"
  | "settings";

export type Route = { page: SimplePage } | { page: "category"; name: string };

const SIMPLE_PAGES: SimplePage[] = [
  "today",
  "upcoming",
  "overdue",
  "all",
  "completed",
  "analytics",
  "help",
  "settings",
];

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "").split("?")[0] ?? "";
  const [first, ...rest] = raw.split("/");
  if (first === "category") {
    const encoded = rest.join("/");
    let name = encoded;
    try {
      name = decodeURIComponent(encoded);
    } catch {
      name = encoded;
    }
    return { page: "category", name };
  }
  if (first && (SIMPLE_PAGES as string[]).includes(first)) {
    return { page: first as SimplePage };
  }
  return { page: "today" };
}

export function routeHash(route: Route): string {
  if (route.page === "category") {
    return `#/category/${encodeURIComponent(route.name)}`;
  }
  return `#/${route.page}`;
}

export function routeKey(route: Route): string {
  return route.page === "category" ? `category:${route.name}` : route.page;
}

/** Random but stable colour for a category chip dot. */
const CATEGORY_COLORS = [
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
  "#84cc16",
];

export function categoryColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % CATEGORY_COLORS.length;
  return CATEGORY_COLORS[index] ?? "#6366f1";
}
