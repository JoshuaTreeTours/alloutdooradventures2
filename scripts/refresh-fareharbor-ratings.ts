import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { getFareHarborProofProducts } from "../src/data/fareharborLeadToGoldProof";
import type { FareHarborProofProduct } from "../src/data/fareharborLeadToGoldProof.generated";
import { fareHarborRating } from "../src/data/fareharborPresentation";
import { ratingKey, savedRatings, type SavedRating } from "../src/data/fareharborRatings";

type Product = Pick<FareHarborProofProduct, "company" | "itemId" | "aggregateRating">;
type Snapshot = Record<string, SavedRating>;
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : {};

export function parseRating(product: Product, body: unknown, previous?: SavedRating): SavedRating | null {
  const ratings = object(object(body).ratings);
  const item = object(ratings.item);
  if (String(item.pk) !== product.itemId || object(item.company).shortname !== product.company) {
    throw new Error("Missing or mismatched supplier/item");
  }

  const google = ratings.google_reviews ?? ratings.googleReviews;
  // Some operators return only cache metadata even when the widget has no reviews.
  const metadataOnly = (value: unknown) =>
    value == null || (typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).every(key => key === "cached_at" || key === "cachedAt"));
  if (metadataOnly(ratings.tripadvisor) && metadataOnly(google)) return null;
  for (const provider of ["TripAdvisor", "Google"] as const) {
    const data = object(provider === "TripAdvisor" ? ratings.tripadvisor : google);
    const count = provider === "TripAdvisor"
      ? data.num_reviews ?? data.numReviews
      : data.user_ratings_total ?? data.userRatingsTotal;
    if (typeof data.rating !== "number" || typeof count !== "number") continue;
    const pair = fareHarborRating({ aggregateRating: { provider, ratingValue: data.rating, reviewCount: count } });
    if (!pair || !Number.isSafeInteger(count) || pair.ratingValue < 1) continue;
    const cached = data.cached_at ?? data.cachedAt;
    const time = cached == null ? Date.now() : Date.parse(String(cached));
    if (!Number.isFinite(time) || time > Date.now() + 300000) throw new Error("Invalid source date");
    const ratingValue = Number(pair.ratingValue.toFixed(1));
    // A cache timestamp can precede a manual widget observation of the same pair.
    // Confirm that match without letting older, conflicting data replace it.
    if (previous && time < Date.parse(previous.asOf) &&
        (previous.provider !== provider || previous.ratingValue !== ratingValue || previous.reviewCount !== count)) {
      throw new Error(`Stale supplier cache (${provider} ${ratingValue}, ${count} reviews, ${cached})`);
    }
    return { provider, ratingValue, reviewCount: count,
      source: "ratings-api", asOf: new Date(time).toISOString() };
  }
  throw new Error("Incomplete provider rating");
}

async function requestRating({ company, itemId }: Product) {
  const url = `https://fareharbor.com/api/v1/companies/${encodeURIComponent(company)}/items/${encodeURIComponent(itemId)}/ratings/`;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "application/json", "User-Agent": "AllOutdoorAdventures-ratings/1.0 (+https://alloutdooradventures.com)" },
    }).catch(() => null);
    if (response?.ok) return response.json();
    const status = response?.status ?? 0;
    await response?.body?.cancel();
    if (attempt === 1 || (status > 0 && status < 500 && status !== 429)) {
      throw new Error(status ? `HTTP ${status}` : "Network failure");
    }
    const seconds = Number(response?.headers.get("retry-after")) || 2;
    await sleep(Math.min(60, seconds) * 1000);
  }
}

export async function refreshRatings(
  products: Product[], previous: Snapshot, request: (p: Product) => Promise<unknown>
) {
  const next = { ...previous };
  const report = {
    processed: 0, verified: 0, changed: 0, unrated: 0, preserved: 0, failed: 0,
    errors: {} as Record<string, string>,
    verifiedRatings: {} as Snapshot,
  };
  for (const product of products) {
    const key = ratingKey(product);
    const old = previous[key] ?? product.aggregateRating;
    report.processed++;
    try {
      const live = parseRating(product, await request(product), previous[key]);
      if (!live) {
        if (old) throw new Error("Previously rated item has no rating");
        report.unrated++;
        continue;
      }
      report.verified++;
      report.verifiedRatings[key] = live;
      if (old?.provider !== live.provider || old.ratingValue !== live.ratingValue || old.reviewCount !== live.reviewCount) {
        next[key] = live;
        report.changed++;
      }
    } catch (error) {
      report.failed++;
      if (old) report.preserved++;
      report.errors[key] = error instanceof Error ? error.message : String(error);
    }
  }
  return { next, report };
}

async function main() {
  const products = getFareHarborProofProducts();
  const { next, report } = await refreshRatings(products, savedRatings, async product => {
    await sleep(200);
    return requestRating(product);
  });
  writeFileSync("fareharbor-rating-report.json", JSON.stringify(report, null, 2) + "\n");
  const { verifiedRatings, errors, ...summary } = report;
  console.log("FareHarbor ratings", summary);
  const sentinel = "yachtamerica/34415";
  console.log("Whale Watching 34415 verification", verifiedRatings[sentinel] ?? errors[sentinel] ?? "unrated");
  if (report.failed) console.warn("Preserved existing data on failures", Object.entries(errors).slice(0, 10));
  const rated = products.filter(p => p.aggregateRating).length;
  if (!report.verified || report.failed > products.length * 0.2 || report.preserved > rated * 0.2) {
    throw new Error("Insufficient FareHarbor coverage. Snapshot withheld. See report.");
  }
  if (report.changed) {
    writeFileSync("data/fareharbor-ratings.json", JSON.stringify(next, null, 2) + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
