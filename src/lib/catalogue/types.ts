export type ImageKind = 'hero' | 'cutout' | 'gallery';

export interface CatalogueImage {
  /** Public URL for the image. */
  url: string;
  /** Natural pixel dimensions. Never display the image wider than this. */
  width: number;
  height: number;
  kind: ImageKind;
  isLowRes: boolean;
  alt: string;
}

export interface FinishSwatch {
  /** Hex colour from data/mappings/finishes.json, or the neutral fallback. */
  color: string;
  /** True when the finish code has no swatch mapping and uses the neutral fallback. */
  unknown: boolean;
}

export interface CatalogueProduct {
  code: string;
  slug: string;
  brandName: string;
  /** Product name without the brand prefix or code suffix (card display). */
  name: string;
  /** Full title from the approved title rule. */
  title: string;
  categorySlug: string;
  categoryName: string;
  variantId: number;
  finishLabel: string | null;
  finishCode: string | null;
  finishSwatch: FinishSwatch;
  sizeLabel: string | null;
  mrpPaise: number | null;
  sellingPricePaise: number | null;
  available: boolean;
  status: 'published' | 'unpublished';
  reviewFlags: string | null;
  image: CatalogueImage | null;
}

export interface FinishFamily {
  name: string;
  sizeLabel: string | null;
  options: CatalogueProduct[];
}

export interface StyleguideData {
  brandName: string;
  products: CatalogueProduct[];
  finishFamily: FinishFamily;
}
