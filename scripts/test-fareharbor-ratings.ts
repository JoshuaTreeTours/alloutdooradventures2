import assert from "node:assert/strict";
import test from "node:test";
import { parseRating, refreshRatings } from "./refresh-fareharbor-ratings";
import { getFareHarborProofByItemId } from "../src/data/fareharborLeadToGoldProof";
import { ratingKey, withCurrentRating, type SavedRating } from "../src/data/fareharborRatings";

const product = getFareHarborProofByItemId("34415")!;
const item = { pk: 34415, company: { shortname: "yachtamerica" } };
const saved: SavedRating = { provider: "Google", ratingValue: 4.9, reviewCount: 489, asOf: "2024-12-24", source: "booking-widget" };
const key = ratingKey(product);
const google = { rating: 4.9, user_ratings_total: 490, cached_at: "2025-01-01T12:26:59+0000" };
const payload = { ratings: { item, google_reviews: google } };

test("new Google count reaches the product and an identical refresh is a no-op", async () => {
  const previous = { [key]: saved };
  const first = await refreshRatings([product], previous, async () => payload);
  assert.equal(first.report.changed, 1);
  const updated = withCurrentRating(product, first.next[key]);
  assert.equal(updated.aggregateRating?.reviewCount, 490);
  assert.equal(updated.offer, product.offer);
  assert.equal(previous[key].reviewCount, 489);
  const second = await refreshRatings([updated], first.next, async () => payload);
  assert.equal(second.report.changed, 0);
  assert.deepEqual(second.next, first.next);
});

test("use complete provider pairs only, including a real count decrease", () => {
  const ratings = { ...payload.ratings, tripadvisor: { rating: 4.7, num_reviews: 230 } };
  assert.equal(parseRating(product, { ratings })?.provider, "TripAdvisor");
  assert.equal(parseRating(product, { ratings: { item, googleReviews: { rating: 4.9, userRatingsTotal: 488 } } }, saved)?.reviewCount, 488);
  assert.throws(() => parseRating(product, { ratings: { item, tripadvisor: { rating: 4.5 }, google_reviews: { user_ratings_total: 30 } } }));
});

test("mismatched identity, bad values, stale cache, missing ratings and failed fetch keep last known pair", async () => {
  for (const ratings of [
    { item }, { item: { ...item, pk: 555 }, google_reviews: google },
    { item: { ...item, company: { shortname: "other" } }, google_reviews: google },
    { item, google_reviews: { ...google, cached_at: "2023-01-01" } },
    { item, google_reviews: { ...google, rating: 7 } },
    { item, google_reviews: { ...google, user_ratings_total: 0 } }, null,
  ]) {
    const result = await refreshRatings([product], { [key]: saved }, async () => {
      if (!ratings) throw new Error("timeout");
      return { ratings };
    });
    assert.equal(result.report.preserved, 1);
    assert.equal(result.next[key], saved);
  }
});

test("a product with no reviews stays unrated", async () => {
  const result = await refreshRatings([{ ...product, aggregateRating: null }], {}, async () => ({ ratings: { item } }));
  assert.equal(result.report.unrated, 1);
  assert.deepEqual(result.next, {});
});

test("cache-only providers are unrated, but cannot erase a prior rating", async () => {
  const metadata = { ratings: { item, google_reviews: { cached_at: google.cached_at } } };
  assert.equal(parseRating(product, metadata), null);
  const { report, next } = await refreshRatings([product], { [key]: saved }, async () => metadata);
  assert.equal(report.preserved, 1);
  assert.equal(next[key], saved);
});

test("an older cache confirms an identical pair without backdating the saved observation", async () => {
  const earlier = { ...google, cached_at: "2024-12-22", user_ratings_total: 489 };
  const { report, next } = await refreshRatings([product], { [key]: saved }, async () =>
    ({ ratings: { item, google_reviews: earlier } }));
  assert.equal(report.verified, 1);
  assert.equal(report.changed, 0);
  assert.equal(next[key], saved);
});
