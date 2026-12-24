import snapshot from "../../data/fareharbor-ratings.json";
import type { FareHarborProofProduct } from "./fareharborLeadToGoldProof.generated";
import { fareHarborRating, type FareHarborRatingValue } from "./fareharborPresentation";

type Identity = Pick<FareHarborProofProduct, "company" | "itemId">;
export type SavedRating = FareHarborRatingValue & {
  source: "booking-widget" | "ratings-api";
  asOf: string;
};

export const ratingKey = ({ company, itemId }: Identity) => `${company}/${itemId}`;
export const savedRatings = snapshot as Record<string, SavedRating>;

// Keep the generated harvest immutable. Never merge fields from different providers.
export function withCurrentRating(
  product: FareHarborProofProduct,
  saved = savedRatings[ratingKey(product)]
): FareHarborProofProduct {
  if (!saved || !Number.isFinite(Date.parse(saved.asOf))) return product;
  const aggregateRating = fareHarborRating({ aggregateRating: saved });
  if (!aggregateRating) return product;
  return {
    ...product,
    aggregateRating,
    ratingProvenance: `${saved.provider} rating ${saved.ratingValue} from ${saved.reviewCount} reviews via FareHarbor ${saved.source} for ${ratingKey(product)} as of ${saved.asOf}.`,
  };
}
