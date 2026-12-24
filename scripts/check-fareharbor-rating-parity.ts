// Run in a fresh process after the snapshot is written, so imports reflect the next build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildFareHarborProofSchemaGraph, getFareHarborProofProducts } from "../src/data/fareharborLeadToGoldProof";
import { fareHarborRating } from "../src/data/fareharborPresentation";
import { ratingKey, savedRatings, type SavedRating } from "../src/data/fareharborRatings";
import { getProofBackedFareHarborTourByCanonicalPath } from "../src/engine6/legacyFh/registry";
import { getEngine6TourRatingSourceOfTruth } from "../src/engine6/ratingSourceOfTruth";

const products = getFareHarborProofProducts();
const live: Record<string, SavedRating> = process.argv[2]
  ? JSON.parse(readFileSync(process.argv[2], "utf8")).verifiedRatings : {};
const checked = new Set<string>();
let rated = 0;
for (const product of products) {
  const key = ratingKey(product);
  assert(!checked.has(key), `Duplicate item ${key}`);
  checked.add(key);
  const pair = fareHarborRating(product);
  if (pair) rated++;
  const source = live[key] ?? savedRatings[key];
  if (source) {
    const expected = fareHarborRating({ aggregateRating: source });
    assert(expected, `Invalid snapshot for ${key}`);
    assert.deepEqual(pair, expected, `Source mismatch for ${key}`);
  }
  const tour = getProofBackedFareHarborTourByCanonicalPath(product.publicPath);
  assert(tour, `No Engine6 route for ${key}`);
  const hero = getEngine6TourRatingSourceOfTruth(tour);
  assert.equal(hero.aggregateRating, pair?.ratingValue ?? null, key);
  assert.equal(hero.reviewCount, pair?.reviewCount ?? null, key);
  const graph = buildFareHarborProofSchemaGraph(product, {
    canonicalUrl: "https://www.alloutdooradventures.com" + product.publicPath,
  });
  const hosts = graph["@graph"].filter(node => node.aggregateRating);
  assert.equal(hosts.length, pair ? 1 : 0, key);
  if (pair) {
    assert.equal(hosts[0]["@type"], "Product", key);
    const schema = hosts[0].aggregateRating as { ratingValue: number; reviewCount: number; author: { name: string } };
    assert.equal(schema.reviewCount, hero.reviewCount, key);
    assert.equal(schema.ratingValue, hero.aggregateRating, key);
    assert.equal(schema.author.name, pair.provider, key);
  }
}
assert(checked.size > 0);
for (const key of Object.keys(live)) assert(checked.has(key), `Unmatched refresh for ${key}`);
console.log("FareHarbor Engine6 parity passed", { checked: checked.size, rated, verified: Object.keys(live).length });
