// ---------------------------------------------------------------------------
// The Prop Library's list of uploaded models, as the App places them. Kept in
// step with the prop store after every upload and delete, and re-read once
// when a placed id is not listed yet, so an upload placed straight away keeps
// its name and category. (It used to work only because the modal happened to
// refill the very array the App had captured when the library opened.)
// ---------------------------------------------------------------------------

import type { CustomPropAssetMeta } from '../propStore.ts';

/** The slice of the prop store the catalog reads. */
export interface CustomAssetSource {
  listAssetMeta(): Promise<CustomPropAssetMeta[]>;
}

export class CustomAssetCatalog {
  /** The current list. The same array object for the catalog's lifetime (the modal shares it). */
  readonly assets: CustomPropAssetMeta[] = [];

  private readonly source: CustomAssetSource;

  constructor(source: CustomAssetSource) {
    this.source = source;
  }

  /** Re-reads the store into `assets` (in place) and returns it. */
  async refresh(): Promise<CustomPropAssetMeta[]> {
    const latest = await this.source.listAssetMeta();
    this.assets.splice(0, this.assets.length, ...latest);
    return this.assets;
  }

  /** The asset with this id, re-reading the store once when it is not listed (a fresh upload). */
  async find(id: string): Promise<CustomPropAssetMeta | undefined> {
    const listed = this.assets.find((a) => a.id === id);
    if (listed) return listed;
    await this.refresh();
    return this.assets.find((a) => a.id === id);
  }
}
